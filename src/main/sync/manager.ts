/**
 * 同步层的对外门面（兼容层）：保留既有导出名，内部已拆成
 * - events.ts：事件订阅/广播（窗口发送由这里注入）
 * - engine-registry.ts：引擎生命周期、预取开关、同步状态
 * - attachment-service.ts：附件下载/任务表/分页查询
 * - operations.ts：消息与文件夹操作、归档规则、正文懒加载
 *
 * 新代码可直接从这些模块 import；这里是组合根，负责把窗口广播与下载任务表接起来。
 */
import { existsSync } from "node:fs"
import { shell } from "electron"
import { broadcast } from "./broadcast"
import { downloadTracker } from "./download-tracker"
import { setSyncBroadcaster } from "./events"

setSyncBroadcaster((event) => broadcast("syncEvent", event))
downloadTracker.setEmitter((tasks) => broadcast("attachmentsDownloads", tasks))

export { emitSync, onSyncEvent } from "./events"
export {
  broadcastAttachmentProgress,
  broadcastAttachmentState
} from "./broadcast"
export {
  cancelDownloadOnEngines,
  engineFor,
  getEngine,
  notifyPrefetchSettingsChanged,
  pauseAutoPrefetchForBatch,
  pauseFirstSync,
  reconnectAccount,
  resumeAutoPrefetchAfterBatch,
  resumeFirstSync,
  scanFolders,
  startAccountSync,
  startSync,
  stopAccountSync,
  stopAccountSyncAndWait,
  stopSync,
  stopSyncAndDrain,
  suppressPrefetchForAttachment,
  syncNow,
  syncOverview,
  syncStatus
} from "./engine-registry"
export {
  cacheAttachment,
  cancelAttachmentDownload,
  clearAttachmentDownloads,
  downloadAttachment,
  listAttachmentDownloads,
  listAttachments,
  recordDownloadPath
} from "./attachment-service"
export {
  archivePreviewForAccount,
  archiveRule,
  archiveStateForAccount,
  copyMessages,
  deleteMessages,
  emptyFolder,
  emptyLocalFolder,
  loadMessageBody,
  markFolderRead,
  markReadRemote,
  moveMessages,
  runArchiveNow,
  saveArchiveRuleForAccount,
  stopArchiveNow,
  stopEmptyFolder,
  trashAllFolder
} from "./operations"

/** 在资源管理器里定位文件；路径失效时返回 false。 */
export function revealAttachment(attachmentId: string): boolean {
  const path = downloadTracker.get(attachmentId)?.path
  if (!path || !existsSync(path)) return false
  shell.showItemInFolder(path)
  return true
}
