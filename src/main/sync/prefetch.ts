/**
 * 新邮件自动预取附件控制器：持久化待预取队列、正文落库后触发、失败退避重试、
 * 超限跳过与设置变化重试、批量操作暂停/恢复。连接与下载器由引擎注入。
 */
import type { Account, AttachmentPrefetchState } from "@shared/types"
import { logger } from "../log"
import { getSettings } from "../db/settings"
import { loadPrefetchQueue, savePrefetchQueue, type PrefetchQueueEntry } from "../db/attachment-prefetch"
import { getMessageAttachments, messageIdsByUids } from "../db/messages"
import { getMessageLocator, needsBody } from "../db/message-body"

const DEBUG = Boolean(process.env.MAILDESK_SYNC_DEBUG)

export interface PrefetchDownloader {
  prefetch(
    messageId: string,
    options: { workerOnly?: boolean; skipAttachmentIds?: string[] }
  ): Promise<{ failed: boolean; skipped: boolean; disabled: boolean }>
}

export interface PrefetchOptions {
  initialReady: boolean
  stopped: () => boolean
  prefetch: PrefetchDownloader["prefetch"]
}

export class PrefetchController {
  /** 持久化的待预取队列（新邮件到达入队；完成移除；失败/超限跳过保留重试） */
  private readonly queue = new Map<string, PrefetchQueueEntry>()
  private readyState: boolean
  private running = false
  /** 手动批量操作进行中：暂停启动新的预取邮件（正在跑的那封允许收尾），结束后恢复 */
  private paused = false
  private timer: NodeJS.Timeout | null = null

  constructor(
    private readonly account: Account,
    private readonly opts: PrefetchOptions
  ) {
    this.readyState = opts.initialReady
    // 重启后续跑上次未完成的预取（含失败重试、超限跳过的条目）
    try {
      for (const entry of loadPrefetchQueue(account.id)) this.queue.set(entry.messageId, entry)
    } catch (error) {
      logger.warn("[sync] load prefetch queue failed", account.email, String(error))
    }
  }

  /** 只有账户已经同步过（不是首次导入）才启用预取。 */
  get ready(): boolean {
    return this.readyState
  }

  /** 首次同步 ready / 普通 bootstrap 完成后放开预取。 */
  markReady(): void {
    this.readyState = true
  }

  private persist(): void {
    try {
      savePrefetchQueue(this.account.id, [...this.queue.values()])
    } catch (error) {
      logger.warn("[sync] save prefetch queue failed", this.account.email, String(error))
    }
  }

  /**
   * 新邮件自动预取附件：只登记入持久化队列，不立刻联网。附件元数据要等正文写库后才存在，
   * 所以正文落库时会通过 `BodySyncContext.onBodySaved` 回到 `handleBodySaved` 再触发。
   * 首次同步/历史回溯的邮件不会经过这里（只在增量批次与对账新增里调用）。
   * 首次同步尚未 ready 时（含后台回溯阶段）只入队不下载，等 `markReady()` 后统一补预取。
   */
  trackNewMessages(folderId: string, uids: number[]): void {
    if (this.opts.stopped() || uids.length === 0) return
    const now = Date.now()
    let changed = false
    // 离线很久后一次可能收到几千封：分块查 id，别撞 SQLite 的绑定参数上限
    for (let offset = 0; offset < uids.length; offset += 500) {
      const ids = [...messageIdsByUids(folderId, uids.slice(offset, offset + 500)).values()]
      for (const id of ids) {
        if (this.queue.has(id)) continue
        this.queue.set(id, {
          messageId: id,
          addedAt: now,
          attempts: 0,
          nextAttemptAt: 0,
          skipped: false
        })
        changed = true
      }
    }
    if (changed) this.persist()
    if (this.readyState) void this.drain()
  }

  /** 正文刚写库：登记过的邮件现在可以预取附件了；首次同步未完成时继续留在队列。 */
  handleBodySaved(messageId: string): void {
    if (!this.readyState || this.opts.stopped()) return
    if (this.queue.has(messageId)) void this.drain()
  }

  /** 首次同步 ready（或普通 bootstrap / 手动同步完成）后，立即重试队列里的待预取邮件。 */
  flushPending(): void {
    if (!this.readyState || this.opts.stopped()) return
    void this.drain(true)
  }

  /** 附件管理页「删除本地副本」：该附件不再被自动预取重新下载（同封其他附件照常）。 */
  suppressAttachment(messageId: string, attachmentId: string): void {
    const entry = this.queue.get(messageId)
    if (!entry) return
    const skip = new Set(entry.skipAttachmentIds ?? [])
    if (skip.has(attachmentId)) return
    skip.add(attachmentId)
    entry.skipAttachmentIds = [...skip]
    this.persist()
  }

  /** 附件管理页列表用：未下载行是否在待预取队列里等待重试 / 因超限跳过。 */
  stateOf(messageId: string): AttachmentPrefetchState | null {
    const entry = this.queue.get(messageId)
    if (!entry) return null
    if (entry.skipped) return "skipped"
    if (entry.attempts > 0 && entry.nextAttemptAt > 0) return "retrying"
    return null
  }

  /** 手动批量下载 / 保存期间暂停自动预取，避免和用户主动操作抢 worker 与带宽。 */
  pause(): void {
    this.paused = true
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  /** 批量操作结束后恢复自动预取队列。 */
  resume(): void {
    if (!this.paused) return
    this.paused = false
    if (this.opts.stopped() || !this.readyState) return
    void this.drain(true)
  }

  /** 设置里的自动下载开关 / 大小上限变化：清掉 skipped 标记并立即重试。 */
  settingsChanged(): void {
    if (this.opts.stopped()) return
    let changed = false
    for (const entry of this.queue.values()) {
      if (entry.skipped) {
        entry.skipped = false
        entry.nextAttemptAt = 0
        changed = true
      }
    }
    if (changed) this.persist()
    if (this.readyState) void this.drain(true)
  }

  /** 引擎停止：清掉重试定时器（队列已持久化）。 */
  dispose(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  private scheduleTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    if (this.opts.stopped() || !this.readyState || this.paused) return
    let next = Number.POSITIVE_INFINITY
    for (const entry of this.queue.values()) {
      if (entry.skipped) continue
      // 0 = 等正文落库后由 onBodySaved 触发，不参与定时轮询
      if (entry.nextAttemptAt <= 0) continue
      if (entry.nextAttemptAt < next) next = entry.nextAttemptAt
    }
    if (!Number.isFinite(next)) return
    const delay = Math.max(1_000, next - Date.now())
    this.timer = setTimeout(() => {
      this.timer = null
      void this.drain()
    }, delay)
    this.timer.unref?.()
  }

  /** 串行下载，避免一次收到几十封带附件的邮件时把服务端会话打满。 */
  private async drain(retryFailedNow = false): Promise<void> {
    if (this.running || this.opts.stopped() || !this.readyState || this.paused) return
    if (!getSettings().attachmentPrefetch) return
    this.running = true
    try {
      for (const [messageId, entry] of [...this.queue]) {
        if (this.opts.stopped() || !this.readyState || this.paused) break
        if (entry.skipped) continue
        if (!retryFailedNow && entry.nextAttemptAt > Date.now()) continue
        // 邮件可能已被删除
        try {
          getMessageLocator(messageId)
        } catch {
          this.queue.delete(messageId)
          this.persist()
          continue
        }
        // 正文还没落库时附件元数据不存在：等 onBodySaved 再触发
        try {
          if (needsBody(messageId)) continue
        } catch {
          this.queue.delete(messageId)
          this.persist()
          continue
        }
        if (getMessageAttachments(messageId).length === 0) {
          this.queue.delete(messageId)
          this.persist()
          continue
        }
        // 只用 worker 连接：调用方可能还握着主连接的文件夹锁
        const result = await this.opts.prefetch(messageId, {
          workerOnly: true,
          skipAttachmentIds: entry.skipAttachmentIds
        })
        if (result.disabled) break
        if (!result.failed && !result.skipped) {
          this.queue.delete(messageId)
          this.persist()
          continue
        }
        entry.attempts += 1
        if (result.skipped && !result.failed) {
          entry.skipped = true
          entry.nextAttemptAt = Number.MAX_SAFE_INTEGER
        } else {
          entry.skipped = false
          const delay = Math.min(30_000 * 2 ** Math.min(entry.attempts - 1, 6), 30 * 60_000)
          entry.nextAttemptAt = Date.now() + delay
        }
        this.persist()
        if (DEBUG) {
          logger.info("[sync] auto prefetch retry scheduled", messageId, {
            attempts: entry.attempts,
            skipped: entry.skipped
          })
        }
      }
    } finally {
      this.running = false
    }
    this.scheduleTimer()
  }
}
