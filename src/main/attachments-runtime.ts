/**
 * 附件导出层与批量执行器的组合根：在这里把真实的下载、预取开关、广播与对话框接起来，
 * 让 attachments-export.ts / attachment-batch.ts 保持为可注入依赖的模块。
 */
import type { BrowserWindow } from "electron"
import type { AttachmentBatchItem, AttachmentBatchSummary } from "@shared/types"
import { logger } from "./log"
import {
  createAttachmentExporter,
  type AttachmentExporter
} from "./attachments-export"
import {
  createAttachmentBatchRunner,
  type AttachmentBatchRunner
} from "./attachment-batch"
import { broadcast, broadcastAttachmentState } from "./sync/broadcast"
import {
  cancelAttachmentDownload,
  dequeueAttachmentDownload,
  downloadAttachment,
  listAttachmentDownloads,
  queueAttachmentDownloads,
  recordDownloadPath
} from "./sync/attachment-service"
import {
  pauseAutoPrefetchForBatch,
  resumeAutoPrefetchAfterBatch,
  suppressPrefetchForAttachment
} from "./sync/engine-registry"

export const exporter: AttachmentExporter = createAttachmentExporter({
  download: downloadAttachment,
  cancelDownload: cancelAttachmentDownload,
  recordPath: recordDownloadPath,
  suppressPrefetch: suppressPrefetchForAttachment,
  broadcastState: broadcastAttachmentState
})

export const {
  existingLocalFile,
  saveAttachmentTo,
  previewAttachment,
  openAttachment,
  locateAttachment,
  isAttachmentRemovable,
  localAttachmentFile,
  chooseBatchSaveDirectory,
  copyAttachmentIntoDirectory,
  deleteAttachment,
  saveAllAttachments
} = exporter

export const batchRunner: AttachmentBatchRunner = createAttachmentBatchRunner({
  download: downloadAttachment,
  cancelDownload: cancelAttachmentDownload,
  listDownloads: listAttachmentDownloads,
  queueDownloads: queueAttachmentDownloads,
  dequeueDownload: dequeueAttachmentDownload,
  localFile: localAttachmentFile,
  isRemovable: isAttachmentRemovable,
  copyIntoDirectory: copyAttachmentIntoDirectory,
  removeAttachment: deleteAttachment,
  chooseDirectory: chooseBatchSaveDirectory,
  pausePrefetch: pauseAutoPrefetchForBatch,
  resumePrefetch: resumeAutoPrefetchAfterBatch,
  broadcast: (state) => broadcast("attachmentsBatch", state),
  logWarn: (message, ...args) => logger.warn(message, ...args)
})

export function batchDownloadAttachments(items: AttachmentBatchItem[]): Promise<AttachmentBatchSummary> {
  return batchRunner.download(items)
}

export function batchSaveAttachments(
  win: BrowserWindow | null,
  items: AttachmentBatchItem[]
): Promise<AttachmentBatchSummary> {
  return batchRunner.save(win, items)
}

export function batchRemoveAttachments(items: AttachmentBatchItem[]): Promise<AttachmentBatchSummary> {
  return batchRunner.remove(items)
}

export function cancelAttachmentBatch(batchId: string): boolean {
  return batchRunner.cancel(batchId)
}
