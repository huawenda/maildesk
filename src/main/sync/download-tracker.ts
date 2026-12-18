/**
 * 附件下载任务表（会话级内存状态）。
 *
 * 现在只保留进行中的任务（完成/失败/取消即移除）与最近完成的手动任务；
 * 是否已缓存以库里的 cached_at 为准。节流广播（进度每秒最多 5 次）也在这里，
 * 通过 `setEmitter` 注入真正的窗口广播，模块本身不依赖 Electron，可直接进单测。
 */
import type { AttachmentProgress, AttachmentStateEvent, DownloadTask } from "@shared/types"
import { getAttachment } from "../db/messages"

const MAX_FINISHED = 20

const isOngoing = (status: DownloadTask["status"]): boolean =>
  status === "queued" || status === "downloading" || status === "prefetching"
/** 进度每秒最多推 5 次，避免自动预取给浮层造成事件风暴。 */
const THROTTLE_MS = 200

export interface DownloadTrackerOptions {
  filenameOf?: (attachmentId: string) => string | null | undefined
  now?: () => number
  throttleMs?: number
}

export class DownloadTracker {
  private readonly tasks = new Map<string, DownloadTask>()
  private emitter: ((tasks: DownloadTask[]) => void) | null = null
  private emitTimer: ReturnType<typeof setTimeout> | null = null
  private emittedAt = 0
  private readonly filenameOf: (attachmentId: string) => string | null | undefined
  private readonly now: () => number
  private readonly throttleMs: number

  constructor(options: DownloadTrackerOptions = {}) {
    this.filenameOf = options.filenameOf ?? (() => undefined)
    this.now = options.now ?? Date.now
    this.throttleMs = options.throttleMs ?? THROTTLE_MS
  }

  /** 注入广播函数：列表变化时调用（含节流后的进度广播）。 */
  setEmitter(emitter: (tasks: DownloadTask[]) => void): void {
    this.emitter = emitter
  }

  private emitNow(): void {
    if (this.emitTimer) {
      clearTimeout(this.emitTimer)
      this.emitTimer = null
    }
    this.emittedAt = this.now()
    this.emitter?.(this.list())
  }

  private emitThrottled(): void {
    const wait = this.throttleMs - (this.now() - this.emittedAt)
    if (wait <= 0) {
      this.emitNow()
      return
    }
    if (this.emitTimer) return
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null
      this.emitNow()
    }, wait)
    this.emitTimer.unref?.()
  }

  /** 统一附件状态 → 任务记录：只保留进行中的任务（完成/失败/取消即移除）。 */
  recordState(event: AttachmentStateEvent): void {
    const now = this.now()
    if (event.status === "prefetching" || event.status === "downloading") {
      const previous = this.tasks.get(event.attachmentId)
      if (previous) {
        const wasActive = previous.status === "downloading" || previous.status === "prefetching"
        previous.status = event.status
        previous.source = event.source
        previous.error = undefined
        if (!wasActive) {
          // 上一次已经结束（历史记录）：重新开始，不要把旧进度/旧路径带进来
          previous.loaded = 0
          previous.startedAt = now
          previous.finishedAt = null
          previous.path = null
        }
      } else {
        this.tasks.set(event.attachmentId, {
          attachmentId: event.attachmentId,
          messageId: event.messageId,
          filename: this.filenameOf(event.attachmentId) ?? "附件",
          status: event.status,
          source: event.source,
          loaded: 0,
          total: null,
          startedAt: now,
          finishedAt: null,
          path: null,
          error: undefined
        })
      }
    } else {
      // 完成 / 失败 / 取消都不再保留历史：附件是否已缓存以库里的 cached_at 为准
      this.tasks.delete(event.attachmentId)
    }
    this.emitNow()
  }

  recordProgress(progress: AttachmentProgress): void {
    const task = this.tasks.get(progress.attachmentId)
    if (!task) return
    task.loaded = progress.loaded
    task.total = progress.total ?? task.total
    if (progress.source) task.source = progress.source
    this.emitThrottled()
  }

  /** 下载中的任务 + 最近完成的手动任务（浮层下线后不再保留历史）。 */
  list(): DownloadTask[] {
    const all = [...this.tasks.values()]
    const active = all.filter((task) => isOngoing(task.status))
    const finished = all
      .filter((task) => !isOngoing(task.status) && task.source === "manual")
      .sort((a, b) => (b.finishedAt ?? b.startedAt) - (a.finishedAt ?? a.startedAt))
      .slice(0, MAX_FINISHED)
    return [...active, ...finished]
  }

  /** 批量下载排队：登记为 queued（不启动传输），让等待中的附件提前出现在「下载中」。 */
  enqueue(items: { attachmentId: string; messageId: string }[]): void {
    const now = this.now()
    let changed = false
    for (const item of items) {
      const previous = this.tasks.get(item.attachmentId)
      if (previous && isOngoing(previous.status)) continue
      this.tasks.set(item.attachmentId, {
        attachmentId: item.attachmentId,
        messageId: item.messageId,
        filename: this.filenameOf(item.attachmentId) ?? "附件",
        status: "queued",
        source: "manual",
        loaded: 0,
        total: null,
        startedAt: now,
        finishedAt: null,
        path: null,
        error: undefined
      })
      changed = true
    }
    if (changed) this.emitNow()
  }

  /** 批量逐项出队：只清 queued，不动已经开始的真实传输。 */
  dequeue(attachmentId: string): void {
    const task = this.tasks.get(attachmentId)
    if (!task || task.status !== "queued") return
    this.tasks.delete(attachmentId)
    this.emitNow()
  }

  get(attachmentId: string): DownloadTask | undefined {
    return this.tasks.get(attachmentId)
  }

  activeIds(): string[] {
    return this.list()
      .filter((task) => isOngoing(task.status))
      .map((task) => task.attachmentId)
  }

  hasActive(attachmentId: string): boolean {
    const task = this.tasks.get(attachmentId)
    return task?.status === "downloading" || task?.status === "prefetching"
  }

  /**
   * 手动下载开始时取得任务记录：已有进行中的任务（自动预取或手动）则共用，
   * 不把预取任务改写成手动，否则取消会把用户正在等待的保存一起杀掉。
   */
  beginManual(messageId: string, attachmentId: string): { task: DownloadTask; shared: boolean } {
    const previous = this.tasks.get(attachmentId)
    if (previous && (previous.status === "downloading" || previous.status === "prefetching")) {
      return { task: previous, shared: true }
    }
    const task: DownloadTask = {
      attachmentId,
      messageId,
      filename: previous?.filename ?? this.filenameOf(attachmentId) ?? "附件",
      status: "downloading",
      source: "manual",
      loaded: 0,
      total: previous?.total ?? null,
      startedAt: this.now(),
      finishedAt: null,
      path: null,
      error: undefined
    }
    this.tasks.set(attachmentId, task)
    this.emitNow()
    return { task, shared: false }
  }

  /** 保存/打开成功后记下落盘路径。 */
  recordPath(attachmentId: string, path: string): void {
    const task = this.tasks.get(attachmentId)
    if (!task) return
    task.path = path
    if (task.status === "downloading") {
      task.status = "done"
      task.finishedAt = this.now()
    }
    this.emitNow()
  }

  /** 手动下载结束：保留为最近的手动记录（done / error），等 clearFinishedManual 或 20 条上限淘汰。 */
  finish(attachmentId: string, status: "done" | "error", error?: string): void {
    const task = this.tasks.get(attachmentId)
    if (!task) return
    task.status = status
    task.finishedAt = this.now()
    task.error = error
    this.emitNow()
  }

  /** 标记为已取消（调用方已经确认取消成功）。 */
  markCanceled(attachmentId: string): boolean {
    const task = this.tasks.get(attachmentId)
    if (!task) return false
    task.status = "canceled"
    task.finishedAt = this.now()
    this.emitNow()
    return true
  }

  /** 清除下载记录：只删已结束的手动下载（完成/失败/取消），自动预取与正在下载的不动。 */
  clearFinishedManual(): number {
    let removed = 0
    for (const [id, task] of [...this.tasks]) {
      if (task.status === "downloading" || task.status === "prefetching") continue
      if (task.source !== "manual") continue
      this.tasks.delete(id)
      removed += 1
    }
    if (removed > 0) this.emitNow()
    return removed
  }
}

/** 全局单例：main 进程共用一份；manager.ts 在加载时注入窗户广播。 */
export const downloadTracker = new DownloadTracker({
  filenameOf: (attachmentId) => getAttachment(attachmentId)?.filename ?? null
})
