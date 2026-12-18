/**
 * 附件管理页的批量任务执行器（会话级，串行）。
 *
 * 三个操作都逐条复用现有单条链路：
 * - download：本地已有副本 / 唯一副本丢失 / 正在传输时跳过，否则按需下载；
 * - save：弹一次目录选择框后逐项复制到目录（缺文件时按需下载）；
 * - remove：只交付已下载且 removable 的项删除本地副本（唯一副本保护在执行器依赖里）。
 *
 * 并发固定为 1：附件下载共用 worker 0 且要拿文件夹锁，串行最稳，也符合限速邮箱的带宽预期。
 * 运行期间暂停所有账户启动新的自动预取邮件，结束（完成 / 取消 / 异常）后恢复；
 * 逐项状态仍走既有 `attachments:state` / `attachments:progress` 事件，批量层只额外广播计数。
 * 任务不持久化：重启后未完成项回到「未下载」。
 *
 * 依赖由 `attachments-runtime.ts` 注入（下载、导出层、预取开关、广播），本模块不直接碰 Electron / 引擎。
 */
import type { BrowserWindow } from "electron"
import type {
  AttachmentBatchItem,
  AttachmentBatchKind,
  AttachmentBatchState,
  AttachmentBatchSummary,
  DownloadTask
} from "@shared/types"

export const MAX_BATCH_ITEMS = 1000

export type BatchOutcome = "done" | "failed" | "skipped" | "canceled"

interface ActiveBatch {
  id: string
  kind: AttachmentBatchKind
  /** save 的目标目录 */
  dir?: string
  canceled: boolean
  currentAttachmentId: string | null
  total: number
  done: number
  failed: number
  skipped: number
  failedIds: string[]
  skippedIds: string[]
}

export interface AttachmentBatchDeps {
  download(messageId: string, attachmentId: string): Promise<unknown | null>
  cancelDownload(attachmentId: string, options?: { allowPrefetch?: boolean }): boolean
  listDownloads(): DownloadTask[]
  /** 批量下载开始：把待处理项登记为排队中（已在传输中的项不动） */
  queueDownloads(items: AttachmentBatchItem[]): void
  /** 单项处理结束 / 任务收尾：清掉仍处于排队中的标记 */
  dequeueDownload(attachmentId: string): void
  localFile(messageId: string, attachmentId: string): Promise<unknown | null>
  isRemovable(messageId: string): boolean
  copyIntoDirectory(
    messageId: string,
    attachmentId: string,
    dir: string,
    isCanceled?: () => boolean
  ): Promise<{ ok: boolean; path?: string; skipped?: boolean }>
  removeAttachment(messageId: string, attachmentId: string): Promise<{ ok: boolean; error?: string }>
  chooseDirectory(win: BrowserWindow | null): Promise<string | null>
  pausePrefetch(): void
  resumePrefetch(): void
  broadcast(state: AttachmentBatchState): void
  logWarn?(message: string, ...args: unknown[]): void
}

export interface AttachmentBatchRunner {
  download(items: AttachmentBatchItem[]): Promise<AttachmentBatchSummary>
  save(win: BrowserWindow | null, items: AttachmentBatchItem[]): Promise<AttachmentBatchSummary>
  remove(items: AttachmentBatchItem[]): Promise<AttachmentBatchSummary>
  cancel(batchId: string): boolean
}

/** 按 attachmentId 去重并截断到上限（保持原顺序）。 */
export function dedupeBatchItems(items: AttachmentBatchItem[]): AttachmentBatchItem[] {
  const seen = new Set<string>()
  const unique: AttachmentBatchItem[] = []
  for (const item of items.slice(0, MAX_BATCH_ITEMS)) {
    if (seen.has(item.attachmentId)) continue
    seen.add(item.attachmentId)
    unique.push(item)
  }
  return unique
}

function stateOf(batch: ActiveBatch, status: AttachmentBatchState["status"]): AttachmentBatchState {
  return {
    id: batch.id,
    kind: batch.kind,
    status,
    total: batch.total,
    done: batch.done,
    failed: batch.failed,
    skipped: batch.skipped
  }
}

function summaryOf(
  batch: ActiveBatch,
  status: AttachmentBatchSummary["status"]
): AttachmentBatchSummary {
  return {
    batchId: batch.id,
    kind: batch.kind,
    status,
    total: batch.total,
    done: batch.done,
    failed: batch.failed,
    skipped: batch.skipped,
    failedIds: batch.failedIds,
    skippedIds: batch.skippedIds,
    ...(batch.dir ? { dir: batch.dir } : {})
  }
}

function emptySummary(
  kind: AttachmentBatchKind,
  status: AttachmentBatchSummary["status"]
): AttachmentBatchSummary {
  return {
    batchId: null,
    kind,
    status,
    total: 0,
    done: 0,
    failed: 0,
    skipped: 0,
    failedIds: [],
    skippedIds: []
  }
}

function busySummary(kind: AttachmentBatchKind): AttachmentBatchSummary {
  return { ...emptySummary(kind, "canceled"), error: "busy: 已有批量任务在进行" }
}

export function createAttachmentBatchRunner(deps: AttachmentBatchDeps): AttachmentBatchRunner {
  let active: ActiveBatch | null = null
  let sequence = 0

  const hasActiveTransfer = (attachmentId: string): boolean =>
    deps
      .listDownloads()
      .some(
        (task) =>
          task.attachmentId === attachmentId &&
          (task.status === "downloading" || task.status === "prefetching")
      )

  const runDownloadItem = async (batch: ActiveBatch, item: AttachmentBatchItem): Promise<BatchOutcome> => {
    // 已有本地副本（另存路径或缓存）、唯一副本丢失、或正在手动/自动下载：不重复发起
    if (await deps.localFile(item.messageId, item.attachmentId)) return "skipped"
    if (!deps.isRemovable(item.messageId)) return "skipped"
    if (hasActiveTransfer(item.attachmentId)) return "skipped"
    if (batch.canceled) return "canceled"
    const result = await deps.download(item.messageId, item.attachmentId)
    if (result) return "done"
    return batch.canceled ? "canceled" : "failed"
  }

  const runSaveItem = async (batch: ActiveBatch, item: AttachmentBatchItem): Promise<BatchOutcome> => {
    if (!batch.dir) return "failed"
    const result = await deps.copyIntoDirectory(
      item.messageId,
      item.attachmentId,
      batch.dir,
      () => batch.canceled
    )
    if (result.ok) return "done"
    if (batch.canceled) return "canceled"
    return result.skipped ? "skipped" : "failed"
  }

  const runRemoveItem = async (batch: ActiveBatch, item: AttachmentBatchItem): Promise<BatchOutcome> => {
    if (!(await deps.localFile(item.messageId, item.attachmentId))) return "skipped"
    if (!deps.isRemovable(item.messageId)) return "skipped"
    if (batch.canceled) return "canceled"
    const result = await deps.removeAttachment(item.messageId, item.attachmentId)
    if (result.ok) return "done"
    return batch.canceled ? "canceled" : "failed"
  }

  const runItem = async (batch: ActiveBatch, item: AttachmentBatchItem): Promise<BatchOutcome> => {
    if (batch.canceled) return "canceled"
    batch.currentAttachmentId = item.attachmentId
    try {
      if (batch.kind === "download") return await runDownloadItem(batch, item)
      if (batch.kind === "save") return await runSaveItem(batch, item)
      return await runRemoveItem(batch, item)
    } catch (error) {
      if (batch.canceled) return "canceled"
      deps.logWarn?.("[attachments] batch item failed", batch.kind, item.attachmentId, String(error))
      return "failed"
    } finally {
      batch.currentAttachmentId = null
      if (batch.kind === "download") deps.dequeueDownload(item.attachmentId)
    }
  }

  const startBatch = async (
    kind: AttachmentBatchKind,
    rawItems: AttachmentBatchItem[],
    options: { dir?: string } = {}
  ): Promise<AttachmentBatchSummary> => {
    if (active) return busySummary(kind)
    const items = dedupeBatchItems(rawItems)
    if (items.length === 0) return emptySummary(kind, "done")

    const batch: ActiveBatch = {
      id: `batch-${Date.now()}-${++sequence}`,
      kind,
      dir: options.dir,
      canceled: false,
      currentAttachmentId: null,
      total: items.length,
      done: 0,
      failed: 0,
      skipped: 0,
      failedIds: [],
      skippedIds: []
    }
    active = batch
    deps.pausePrefetch()
    if (kind === "download") deps.queueDownloads(items)
    try {
      deps.broadcast(stateOf(batch, "running"))
      for (const item of items) {
        if (batch.canceled) break
        const outcome = await runItem(batch, item)
        if (outcome === "canceled") break
        if (outcome === "done") batch.done += 1
        else if (outcome === "skipped") {
          batch.skipped += 1
          batch.skippedIds.push(item.attachmentId)
        } else {
          batch.failed += 1
          batch.failedIds.push(item.attachmentId)
        }
        deps.broadcast(stateOf(batch, "running"))
      }
      // 取消时剩余项还在排队，统一清掉（已出队的项是无操作）
      if (kind === "download") {
        for (const item of items) deps.dequeueDownload(item.attachmentId)
      }
      const status = batch.canceled ? "canceled" : "done"
      deps.broadcast(stateOf(batch, status))
      return summaryOf(batch, status)
    } finally {
      active = null
      deps.resumePrefetch()
    }
  }

  return {
    download: (items) => startBatch("download", items),
    save: async (win, items) => {
      if (active) return busySummary("save")
      const dir = await deps.chooseDirectory(win)
      if (!dir) return emptySummary("save", "canceled")
      return startBatch("save", items, { dir })
    },
    remove: (items) => startBatch("remove", items),
    cancel: (batchId) => {
      const batch = active
      if (!batch || batch.id !== batchId || batch.canceled) return false
      batch.canceled = true
      if (batch.currentAttachmentId) {
        deps.cancelDownload(batch.currentAttachmentId, { allowPrefetch: true })
      }
      return true
    }
  }
}
