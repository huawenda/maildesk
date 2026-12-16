/**
 * 附件管理页的批量任务执行器（会话级，串行）。
 *
 * 三个操作都逐条复用现有单条链路：
 * - download：`localAttachmentFile` 判已下载/丢失/进行中后调 `downloadAttachment`；
 * - save：弹一次目录选择框后逐项 `copyAttachmentIntoDirectory`（缺文件时按需下载）；
 * - remove：只交付已下载且 `isAttachmentRemovable` 的项给 `deleteAttachment`（唯一副本保护在那边）。
 *
 * 并发固定为 1：附件下载共用 worker 0 且要拿文件夹锁，串行最稳，也符合限速邮箱的带宽预期。
 * 运行期间暂停所有账户启动新的自动预取邮件（`pauseAutoPrefetchForBatch`），结束（完成 / 取消 /
 * 异常）后恢复；逐项状态仍走既有 `attachments:state` / `attachments:progress` 事件，批量层只
 * 额外广播计数（`attachments:batch`）。任务不持久化：重启后未完成项回到「未下载」。
 */
import { BrowserWindow } from "electron"
import { CH } from "@shared/channels"
import type {
  AttachmentBatchItem,
  AttachmentBatchKind,
  AttachmentBatchState,
  AttachmentBatchSummary
} from "@shared/types"
import { logger } from "./log"
import {
  chooseBatchSaveDirectory,
  copyAttachmentIntoDirectory,
  deleteAttachment,
  isAttachmentRemovable,
  localAttachmentFile
} from "./attachments-export"
import {
  cancelAttachmentDownload,
  downloadAttachment,
  listAttachmentDownloads,
  pauseAutoPrefetchForBatch,
  resumeAutoPrefetchAfterBatch
} from "./sync/manager"

const MAX_ITEMS = 1000

type Outcome = "done" | "failed" | "skipped" | "canceled"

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

let active: ActiveBatch | null = null
let sequence = 0

function broadcastBatch(state: AttachmentBatchState): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(CH.attachmentsBatch, state)
  }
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

function emptySummary(kind: AttachmentBatchKind, status: AttachmentBatchSummary["status"]): AttachmentBatchSummary {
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

function dedupe(items: AttachmentBatchItem[]): AttachmentBatchItem[] {
  const seen = new Set<string>()
  const unique: AttachmentBatchItem[] = []
  for (const item of items.slice(0, MAX_ITEMS)) {
    if (seen.has(item.attachmentId)) continue
    seen.add(item.attachmentId)
    unique.push(item)
  }
  return unique
}

function hasActiveTransfer(attachmentId: string): boolean {
  return listAttachmentDownloads().some(
    (task) =>
      task.attachmentId === attachmentId &&
      (task.status === "downloading" || task.status === "prefetching")
  )
}

async function runDownloadItem(batch: ActiveBatch, item: AttachmentBatchItem): Promise<Outcome> {
  // 已有本地副本（另存路径或缓存）、唯一副本丢失、或正在手动/自动下载：不重复发起
  if (await localAttachmentFile(item.messageId, item.attachmentId)) return "skipped"
  if (!isAttachmentRemovable(item.messageId)) return "skipped"
  if (hasActiveTransfer(item.attachmentId)) return "skipped"
  if (batch.canceled) return "canceled"
  const result = await downloadAttachment(item.messageId, item.attachmentId)
  if (result) return "done"
  return batch.canceled ? "canceled" : "failed"
}

async function runSaveItem(batch: ActiveBatch, item: AttachmentBatchItem): Promise<Outcome> {
  if (!batch.dir) return "failed"
  const result = await copyAttachmentIntoDirectory(
    item.messageId,
    item.attachmentId,
    batch.dir,
    () => batch.canceled
  )
  if (result.ok) return "done"
  if (batch.canceled) return "canceled"
  return result.skipped ? "skipped" : "failed"
}

async function runRemoveItem(batch: ActiveBatch, item: AttachmentBatchItem): Promise<Outcome> {
  if (!(await localAttachmentFile(item.messageId, item.attachmentId))) return "skipped"
  if (!isAttachmentRemovable(item.messageId)) return "skipped"
  if (batch.canceled) return "canceled"
  const result = await deleteAttachment(item.messageId, item.attachmentId)
  if (result.ok) return "done"
  return batch.canceled ? "canceled" : "failed"
}

async function runItem(batch: ActiveBatch, item: AttachmentBatchItem): Promise<Outcome> {
  if (batch.canceled) return "canceled"
  batch.currentAttachmentId = item.attachmentId
  try {
    if (batch.kind === "download") return await runDownloadItem(batch, item)
    if (batch.kind === "save") return await runSaveItem(batch, item)
    return await runRemoveItem(batch, item)
  } catch (error) {
    if (batch.canceled) return "canceled"
    logger.warn("[attachments] batch item failed", batch.kind, item.attachmentId, String(error))
    return "failed"
  } finally {
    batch.currentAttachmentId = null
  }
}

async function startBatch(
  kind: AttachmentBatchKind,
  rawItems: AttachmentBatchItem[],
  options: { dir?: string } = {}
): Promise<AttachmentBatchSummary> {
  if (active) return busySummary(kind)
  const items = dedupe(rawItems)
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
  pauseAutoPrefetchForBatch()
  try {
    broadcastBatch(stateOf(batch, "running"))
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
      broadcastBatch(stateOf(batch, "running"))
    }
    const status = batch.canceled ? "canceled" : "done"
    broadcastBatch(stateOf(batch, status))
    return summaryOf(batch, status)
  } finally {
    active = null
    resumeAutoPrefetchAfterBatch()
  }
}

export function batchDownloadAttachments(items: AttachmentBatchItem[]): Promise<AttachmentBatchSummary> {
  return startBatch("download", items)
}

export async function batchSaveAttachments(
  win: BrowserWindow | null,
  items: AttachmentBatchItem[]
): Promise<AttachmentBatchSummary> {
  if (active) return busySummary("save")
  const dir = await chooseBatchSaveDirectory(win)
  if (!dir) return emptySummary("save", "canceled")
  return startBatch("save", items, { dir })
}

export function batchRemoveAttachments(items: AttachmentBatchItem[]): Promise<AttachmentBatchSummary> {
  return startBatch("remove", items)
}

export function cancelAttachmentBatch(batchId: string): boolean {
  const batch = active
  if (!batch || batch.id !== batchId || batch.canceled) return false
  batch.canceled = true
  if (batch.currentAttachmentId) {
    cancelAttachmentDownload(batch.currentAttachmentId, { allowPrefetch: true })
  }
  return true
}
