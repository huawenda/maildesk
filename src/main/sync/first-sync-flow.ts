/**
 * 首次同步状态机（first_sync，迁移 v22）：connecting → discovering → inbox → folders →
 * backfill → ready，按持久化阶段续跑；暂停/恢复与完成收尾也在这里。
 */
import type { Account, FirstSyncPhase, FirstSyncSnapshot, Folder, SyncEvent, SyncState } from "@shared/types"
import { logger } from "../log"
import { getFolder, listFolders } from "../db/folders"
import { addFirstSyncMessages, getFirstSync, updateFirstSync } from "../db/first-sync"

export interface FirstSyncOptions {
  account: Account
  stopped(): boolean
  emit(event: SyncEvent): void
  setState(state: SyncState): void
  ensureConnected(): Promise<void>
  refreshFolders(): Promise<unknown>
  /** 发现阶段结束后把本次 STATUS 快照种进对账基线（引擎持有快照表与轮数）。 */
  seedReconcileSnapshots(): void
  /** 进入空闲：选回 INBOX、记录 lastSyncAt、启动轮询/对账/健康检查/归档定时器并补一次归档检查。 */
  enterIdle(): Promise<void>
  syncFolder(folder: Folder, limit: number, quiet?: boolean): Promise<number>
  syncLimit(folder: Folder): number
  inboxFolder(): Folder | undefined
  connectionUsable(): boolean
  startBackfill(onDone: () => void): void
  stopAndDrain(): Promise<void>
  /** 首次同步全部完成：放开附件预取并补跑积压队列。 */
  onReady(): void
  /** 补全历史阶段的真实回溯进度（跨全部启用文件夹汇总）。 */
  backfillProgress(): { done: number; total: number }
}

export class FirstSyncController {
  snapshot: FirstSyncSnapshot | null
  /** 正在跑首次同步：非收件箱文件夹不内联正文。 */
  active = false

  constructor(private readonly opts: FirstSyncOptions) {
    // 首次同步中断后从已完成的阶段续跑；ready 的记录只留作历史
    const first = getFirstSync(opts.account.id)
    this.snapshot = first && first.phase !== "ready" ? first : null
  }

  get pending(): boolean {
    return this.snapshot !== null
  }

  get paused(): boolean {
    return this.snapshot?.paused === true
  }

  /** 对外快照：backfill 阶段附带实时回溯进度（持久化字段之外算出来，不写库）。 */
  get view(): FirstSyncSnapshot | null {
    if (!this.snapshot) return null
    if (this.snapshot.phase !== "backfill") return this.snapshot
    const progress = this.opts.backfillProgress()
    return { ...this.snapshot, backfillDone: progress.done, backfillTotal: progress.total }
  }

  private patch(
    patch: Partial<{
      phase: FirstSyncPhase
      foldersTotal: number
      foldersDone: number
      messagesFetched: number
      error: string | null
      completedAt: number | null
      paused: boolean
    }>
  ): void {
    if (!this.snapshot) return
    updateFirstSync(this.opts.account.id, patch)
    this.snapshot = { ...this.snapshot, ...patch, updatedAt: Date.now() }
  }

  /** 阶段推进并发事件；卡片与同步状态页都只看这个快照。 */
  private setPhase(phase: FirstSyncPhase): void {
    if (!this.snapshot || this.snapshot.phase === phase) return
    this.patch({ phase })
    this.emit()
  }

  emit(extra: { folder?: string; done?: boolean; durationMs?: number } = {}): void {
    const first = this.snapshot
    if (!first) return
    const backfill = first.phase === "backfill" ? this.opts.backfillProgress() : null
    this.opts.emit({
      type: "first-sync",
      accountId: this.opts.account.id,
      phase: first.phase,
      foldersTotal: first.foldersTotal,
      foldersDone: first.foldersDone,
      messagesFetched: first.messagesFetched,
      ...(backfill ? { backfillDone: backfill.done, backfillTotal: backfill.total } : {}),
      ...(extra.folder ? { folder: extra.folder } : {}),
      ...(extra.done ? { done: true } : {}),
      ...(extra.durationMs !== undefined ? { durationMs: extra.durationMs } : {}),
      ...(first.paused ? { paused: true } : {}),
      ...(first.error ? { error: first.error } : {})
    })
  }

  /** 首次同步失败：保留阶段，只把原因写进快照给卡片与面板。 */
  reportError(message: string): void {
    if (!this.snapshot) return
    this.patch({ error: message })
    this.emit()
  }

  /** 已同步过的启用文件夹数（游标已建立），用来算 foldersDone；续跑时也成立。 */
  private syncedFolderCount(): number {
    return listFolders(this.opts.account.id).filter(
      (folder) => folder.enabled && folder.uidValidity !== null
    ).length
  }

  async flow(): Promise<void> {
    const first = this.snapshot
    if (!first || first.paused) return
    this.active = true
    try {
      await this.opts.ensureConnected()
      if (this.opts.stopped()) return
      // 重连成功：上一次失败的错误不再展示，卡片回到正常阶段
      if (this.snapshot?.error) {
        this.patch({ error: null })
        this.emit()
      }
      if (this.snapshot?.phase === "connecting") {
        this.setPhase("discovering")
      }

      if (this.snapshot?.phase === "discovering") {
        await this.opts.refreshFolders()
        if (this.opts.stopped()) return
        this.opts.seedReconcileSnapshots()
        const enabled = listFolders(this.opts.account.id).filter((folder) => folder.enabled)
        this.patch({ foldersTotal: enabled.length, foldersDone: this.syncedFolderCount() })
        this.emit()
        this.setPhase("inbox")
      }

      // 收件箱优先：首屏落库后用户就能读信，其余文件夹在后台继续
      if (this.snapshot?.phase === "inbox") {
        const inbox = this.opts.inboxFolder()
        if (inbox && inbox.enabled) {
          this.emit({ folder: inbox.path })
          try {
            const added = await this.opts.syncFolder(inbox, this.opts.syncLimit(inbox))
            addFirstSyncMessages(this.opts.account.id, added)
            if (this.snapshot) this.snapshot.messagesFetched += added
          } catch (error) {
            // 收件箱失败不阻塞其他文件夹：记下后继续，让下一轮自愈
            logger.error("[sync] first sync inbox failed", this.opts.account.email, String(error))
          }
        }
        this.patch({ foldersDone: this.syncedFolderCount(), error: null })
        this.emit()
        if (this.opts.stopped()) return
        this.setPhase("folders")
      }

      if (this.snapshot?.phase === "folders") {
        const folders = listFolders(this.opts.account.id).filter(
          (folder) => folder.enabled && folder.role !== "inbox"
        )
        for (const folder of folders) {
          if (this.opts.stopped()) return
          const current = getFolder(folder.id) ?? folder
          // 续跑时跳过已经建立游标的箱子，不重复扫一遍
          if (current.uidValidity !== null && current.lastSyncedUid > 0) continue
          this.emit({ folder: folder.path })
          try {
            const added = await this.opts.syncFolder(current, this.opts.syncLimit(current))
            addFirstSyncMessages(this.opts.account.id, added)
            if (this.snapshot) this.snapshot.messagesFetched += added
          } catch (error) {
            if (!this.opts.connectionUsable()) throw error
            logger.error("[sync] first sync folder failed", this.opts.account.email, folder.path, String(error))
          }
          this.patch({ foldersDone: this.syncedFolderCount() })
          this.emit({ folder: folder.path })
        }
        if (this.opts.stopped()) return
        this.setPhase("backfill")
      }

      // 历史回溯放在后台：头部翻到 syncDays 边界（或到底）后才把阶段推到 ready。
      // 不 await 它——大邮箱回溯要几分钟，不能让「立即同步」和已读推送排在队列后面。
      if (this.snapshot?.phase === "backfill" && !this.opts.stopped()) {
        this.emit()
        // 注意：这里不放开附件预取；首次同步的后台回溯还没结束，新邮件附件预取要等
        // finish() 里 ready 后再统一补跑，避免和首次拉取抢带宽。
        await this.opts.enterIdle()
        this.opts.startBackfill(() => this.finish())
      }
    } finally {
      this.active = false
    }
  }

  /** 回溯完成后收尾：阶段 ready + completed_at；进程已停则保留阶段等下次续跑。 */
  finish(): void {
    if (this.opts.stopped()) return
    if (!this.snapshot || this.snapshot.phase !== "backfill" || this.snapshot.paused) return
    const completedAt = Date.now()
    this.patch({ foldersDone: this.syncedFolderCount(), error: null })
    this.setPhase("ready")
    this.patch({ completedAt })
    this.emit({ done: true, durationMs: completedAt - this.snapshot.startedAt })
    // 完成后的增量走普通 bootstrap；面板需要历史时从 first_sync 表读
    this.snapshot = null
    // 首次同步全部结束才放开附件预取：把回溯期间到达的新邮件补进预取队列
    this.opts.onReady()
  }

  /**
   * 暂停首次同步：保留阶段与游标，停止引擎（连接、定时器、回溯），恢复时重新 start()。
   * 当前正在写的那一批会先收尾，不丢已落库数据。
   */
  async pause(): Promise<void> {
    if (!this.snapshot || this.snapshot.paused) return
    this.patch({ paused: true })
    this.emit()
    await this.opts.stopAndDrain()
  }
}
