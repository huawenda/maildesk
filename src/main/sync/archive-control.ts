/**
 * 自动存档控制器：手动/定时触发互斥、安全点停止与归档轮次执行（细节见 archive-pass.ts）。
 */
import type { ImapFlow } from "imapflow"
import type { Account, ArchiveProgress, ArchiveState, Folder } from "@shared/types"
import { logger } from "../log"
import { getArchiveRule } from "../db/archive"
import { type ArchiveRunOutcome } from "./archive"
import { runArchivePass, type ArchivePassContext } from "./archive-pass"
import type { CachedAttachment } from "../attachments"

/** 自动存档检查间隔：6 小时扫一轮；两次运行至少隔 1 小时，避免频繁触网。 */
const ARCHIVE_MIN_GAP = 60 * 60_000

export interface ArchiveControlOptions {
  account: Account
  stopped(): boolean
  connectionUsable(): boolean
  prefetchReady(): boolean
  schedule<T>(task: () => Promise<T>): Promise<T>
  track(promise: Promise<ArchiveRunOutcome>): Promise<ArchiveRunOutcome>
  client(): ImapFlow | null
  ensureConnected(): Promise<void>
  fetchBodyNow(messageId: string): Promise<boolean>
  downloadAttachment(messageId: string, attachmentId: string): Promise<CachedAttachment | null>
  deleteServerCopy(folder: Folder, uid: number): Promise<void>
  forgetPendingFlag(folderId: string, uid: number): void
  emitArchiveProgress: ArchivePassContext["onProgress"]
  emit: ArchivePassContext["onArchived"]
  openInboxForIdle(): Promise<void>
}

export class ArchiveController {
  private promise: Promise<ArchiveRunOutcome> | null = null
  private halt = false
  private progress: ArchiveProgress | null = null

  constructor(private readonly opts: ArchiveControlOptions) {}

  get running(): boolean {
    return this.promise !== null
  }

  /** 后台运行状态与最后一帧进度：弹窗关掉再打开时用它恢复（2026-12-18）。 */
  get state(): ArchiveState {
    return { running: this.promise !== null, progress: this.progress }
  }

  /** 手动「立即归档」：走同步队列，和收信/对账串行；同一时刻只跑一轮。 */
  now(): Promise<ArchiveRunOutcome> {
    // 同一账户同一时刻只允许一轮归档：手动和定时重叠时复用同一个 Promise，
    // 不再往队列里塞第二轮（否则两轮候选会重叠，纯属浪费）。
    if (this.promise) return this.promise
    this.halt = false
    const task = this.opts.track(this.opts.schedule(() => this.pass()))
    this.promise = task
    void task.finally(() => {
      if (this.promise === task) this.promise = null
    })
    return task
  }

  /** 归档安全点停止：当前一封结束就收尾；已经归档的保留。 */
  stop(): boolean {
    if (!this.promise) return false
    this.halt = true
    return true
  }

  /** 定时器用：规则关着就什么都不做，避免每一轮都去读库之后又空跑。 */
  maybeOnTimer(): void {
    if (this.opts.stopped() || this.promise) return
    if (!this.opts.connectionUsable()) return
    const rule = getArchiveRule(this.opts.account.id)
    if (!rule.enabled || !this.opts.prefetchReady()) return
    if (rule.lastRunAt && Date.now() - rule.lastRunAt < ARCHIVE_MIN_GAP) return
    void this.now().catch((error) => {
      logger.error("[archive] timer run failed", this.opts.account.email, String(error))
    })
  }

  private pass(): Promise<ArchiveRunOutcome> {
    this.progress = null
    return runArchivePass({
      account: this.opts.account,
      client: () => this.opts.client(),
      ensureConnected: () => this.opts.ensureConnected(),
      stopped: () => this.opts.stopped(),
      fetchBodyNow: (messageId) => this.opts.fetchBodyNow(messageId),
      downloadAttachment: (messageId, attachmentId) =>
        this.opts.downloadAttachment(messageId, attachmentId),
      deleteServerCopy: (folder, uid) => this.opts.deleteServerCopy(folder, uid),
      shouldStop: () => this.halt,
      forgetPendingFlag: (folderId, uid) => this.opts.forgetPendingFlag(folderId, uid),
      onProgress: (progress) => {
        this.progress = progress
        this.opts.emitArchiveProgress(progress)
      },
      onArchived: (event) => this.opts.emit(event),
      openInboxForIdle: () => this.opts.openInboxForIdle()
    }).finally(() => {
      this.progress = null
    })
  }
}
