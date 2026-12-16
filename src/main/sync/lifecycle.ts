/**
 * 引擎的后台定时器与重连调度：轮询、对账、归档定时器，以及断线退避重连。
 */
import type { Folder } from "@shared/types"
import { logger } from "../log"
import { listFolders } from "../db/folders"

const BACKOFF_MAX = 60_000
const POLL_INTERVAL = 60_000
const RECONCILE_INTERVAL = 3 * 60_000
const ARCHIVE_INTERVAL = 6 * 60 * 60_000

export interface LifecycleOptions {
  accountEmail: string
  stopped(): boolean
  connectionUsable(): boolean
  setError(message: string): void
  schedule(task: () => void | Promise<void>): void
  reconcile(reason: string): void | Promise<void>
  dropDeadConnection(): void
  maybeArchiveOnTimer(): void
  bootstrap(): void | Promise<void>
  pollFolders(): Promise<void>
}

export class SyncLifecycle {
  private failures = 0
  private retryTimer: NodeJS.Timeout | null = null
  private pollTimer: NodeJS.Timeout | null = null
  private reconcileTimer: NodeJS.Timeout | null = null
  private archiveTimer: NodeJS.Timeout | null = null
  nextPollAt?: number
  nextReconcileAt?: number
  nextRetryAt?: number

  constructor(private readonly opts: LifecycleOptions) {}

  noteConnected(): void {
    this.failures = 0
  }

  startReconcileTimer(): void {
    if (this.reconcileTimer) return
    this.nextReconcileAt = Date.now() + RECONCILE_INTERVAL
    this.reconcileTimer = setInterval(() => {
      this.nextReconcileAt = Date.now() + RECONCILE_INTERVAL
      if (this.opts.stopped()) return
      if (!this.opts.connectionUsable()) {
        this.opts.dropDeadConnection()
        return
      }
      // 对账会逐个文件夹取 UID+FLAGS，排在同步队列里，别和正文拉取抢锁
      this.opts.schedule(() => this.opts.reconcile("timer"))
    }, RECONCILE_INTERVAL)
  }

  startArchiveTimer(): void {
    if (this.archiveTimer) return
    this.archiveTimer = setInterval(() => this.opts.maybeArchiveOnTimer(), ARCHIVE_INTERVAL)
  }

  startPolling(): void {
    if (this.pollTimer) return
    this.nextPollAt = Date.now() + POLL_INTERVAL
    this.pollTimer = setInterval(() => {
      this.nextPollAt = Date.now() + POLL_INTERVAL
      if (this.opts.stopped()) return
      if (!this.opts.connectionUsable()) {
        this.opts.dropDeadConnection()
        return
      }
      // 轮询走同步队列，永远排在手动同步与正文拉取之后；失败只记日志，不打断连接
      this.opts.schedule(() => this.opts.pollFolders())
    }, POLL_INTERVAL)
  }

  scheduleReconnect(): void {
    if (this.opts.stopped() || this.retryTimer) return
    this.failures += 1
    const delay = Math.min(1000 * 2 ** Math.min(this.failures, 6), BACKOFF_MAX)
    if (this.failures >= 3) this.opts.setError("连接中断，正在重试")
    this.nextRetryAt = Date.now() + delay
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      this.nextRetryAt = undefined
      this.opts.schedule(async () => this.opts.bootstrap())
    }, delay)
  }

  /** 引擎停止：清理全部定时器与待重连状态。 */
  dispose(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.retryTimer = null
    if (this.pollTimer) clearInterval(this.pollTimer)
    this.pollTimer = null
    if (this.reconcileTimer) clearInterval(this.reconcileTimer)
    this.reconcileTimer = null
    if (this.archiveTimer) clearInterval(this.archiveTimer)
    this.archiveTimer = null
    this.nextPollAt = undefined
    this.nextReconcileAt = undefined
    this.nextRetryAt = undefined
  }
}

/** 60s 兜底轮询：对所有「已启用且同步过」的文件夹各做一次常规增量（quiet，不切状态灯）。 */
export async function pollFoldersWith(opts: {
  accountId: string
  accountEmail: string
  stopped(): boolean
  connectionUsable(): boolean
  dropDeadConnection(): void
  syncFolder(folder: Folder, limit: number, quiet: boolean): Promise<number>
  syncLimit(folder: Folder): number
  openInboxForIdle(): Promise<void>
  onIdle(): void
}): Promise<void> {
  if (!opts.connectionUsable() || opts.stopped()) return
  // 新文件夹（uidValidity 还是 null）没有游标，交给 syncAll 先建游标
  const folders = listFolders(opts.accountId).filter(
    (folder) => folder.enabled && folder.uidValidity !== null
  )
  for (const folder of folders) {
    if (opts.stopped()) return
    try {
      await opts.syncFolder(folder, opts.syncLimit(folder), true)
    } catch (error) {
      // 连接断了：先自愈，别拿死连接把剩下的文件夹都试一遍
      if (!opts.connectionUsable()) {
        opts.dropDeadConnection()
        return
      }
      // 单个箱子失败（权限、刚被删）不影响其他文件夹继续轮询
      logger.error("[sync] poll folder failed", opts.accountEmail, folder.path, String(error))
    }
  }
  if (!opts.connectionUsable()) return
  await opts.openInboxForIdle()
  opts.onIdle()
}
