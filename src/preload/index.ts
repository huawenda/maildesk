import { contextBridge, ipcRenderer } from "electron"
import { CH } from "@shared/channels"
import type {
  ArchiveProgress,
  FolderEmptyProgress,
  AttachmentBatchState,
  AttachmentProgress,
  AttachmentStateEvent,
  DownloadTask,
  MailApi,
  SyncEvent
} from "@shared/types"

const api: MailApi = {
  accounts: {
    list: () => ipcRenderer.invoke(CH.accountsList),
    test: (input) => ipcRenderer.invoke(CH.accountsTest, input),
    discover: (input) => ipcRenderer.invoke(CH.accountsDiscover, input),
    create: (input) => ipcRenderer.invoke(CH.accountsCreate, input),
    update: (id, patch) => ipcRenderer.invoke(CH.accountsUpdate, { id, patch }),
    remove: (id) => ipcRenderer.invoke(CH.accountsRemove, id)
  },
  folders: {
    list: (accountId) => ipcRenderer.invoke(CH.foldersList, accountId),
    scan: (accountId) => ipcRenderer.invoke(CH.foldersScan, accountId),
    setEnabled: (accountId, paths) => ipcRenderer.invoke(CH.foldersSetEnabled, accountId, paths),
    reorder: (ids) => ipcRenderer.invoke(CH.foldersReorder, ids),
    markRead: (folderId) => ipcRenderer.invoke(CH.foldersMarkRead, folderId),
    empty: (folderId) => ipcRenderer.invoke(CH.foldersEmpty, folderId),
    trashAll: (folderId) => ipcRenderer.invoke(CH.foldersTrashAll, folderId),
    emptyLocal: (folderId) => ipcRenderer.invoke(CH.foldersEmptyLocal, folderId),
    stopEmpty: (folderId) => ipcRenderer.invoke(CH.foldersEmptyStop, folderId),
    onEmptyProgress: (cb) => {
      const listener = (_event: unknown, payload: FolderEmptyProgress) => cb(payload)
      ipcRenderer.on(CH.foldersEmptyProgress, listener)
      return () => {
        ipcRenderer.removeListener(CH.foldersEmptyProgress, listener)
      }
    },
    usage: (accountId) => ipcRenderer.invoke(CH.foldersUsage, accountId),
    local: () => ipcRenderer.invoke(CH.foldersLocal),
    ensureArchive: (accountId) => ipcRenderer.invoke(CH.foldersEnsureArchive, accountId),
    createLocal: (name) => ipcRenderer.invoke(CH.foldersCreateLocal, name),
    renameLocal: (id, name) => ipcRenderer.invoke(CH.foldersRenameLocal, id, name),
    deleteLocal: (id) => ipcRenderer.invoke(CH.foldersDeleteLocal, id)
  },
  archive: {
    rule: (accountId) => ipcRenderer.invoke(CH.archiveRule, accountId),
    saveRule: (accountId, rule) => ipcRenderer.invoke(CH.archiveSave, accountId, rule),
    preview: (accountId, rule) => ipcRenderer.invoke(CH.archivePreview, accountId, rule),
    run: (accountId) => ipcRenderer.invoke(CH.archiveRun, accountId),
    stop: (accountId) => ipcRenderer.invoke(CH.archiveStop, accountId),
    onProgress: (cb) => {
      const listener = (_event: unknown, payload: ArchiveProgress) => cb(payload)
      ipcRenderer.on(CH.archiveProgress, listener)
      return () => {
        ipcRenderer.removeListener(CH.archiveProgress, listener)
      }
    }
  },
  messages: {
    list: (folderId) => ipcRenderer.invoke(CH.messagesList, { folderId }),
    get: (id) => ipcRenderer.invoke(CH.messagesGet, id),
    summary: (id) => ipcRenderer.invoke(CH.messagesSummary, id),
    setRead: (ids, read) => ipcRenderer.invoke(CH.messagesSetRead, { ids, read }),
    setFlagged: (ids, flagged) => ipcRenderer.invoke(CH.messagesSetFlagged, { ids, flagged }),
  move: (ids, targetFolderId) => ipcRenderer.invoke(CH.messagesMove, { ids, targetFolderId }),
  copy: (ids, targetFolderId) => ipcRenderer.invoke(CH.messagesCopy, { ids, targetFolderId }),
  remove: (ids, permanent) => ipcRenderer.invoke(CH.messagesDelete, { ids, permanent }),
    unreadCounts: () => ipcRenderer.invoke(CH.messagesUnreadCounts)
  },
  attachments: {
    save: (messageId, attachmentId) =>
      ipcRenderer.invoke(CH.attachmentsSave, { messageId, attachmentId }),
    saveAll: (messageId) => ipcRenderer.invoke(CH.attachmentsSaveAll, messageId),
    preview: (messageId, attachmentId) =>
      ipcRenderer.invoke(CH.attachmentsPreview, { messageId, attachmentId }),
    open: (messageId, attachmentId) =>
      ipcRenderer.invoke(CH.attachmentsOpen, { messageId, attachmentId }),
    /** 订阅下载进度（保存 / 打开 / 预览共用），返回取消订阅函数 */
    onProgress: (cb) => {
      const listener = (_event: unknown, payload: AttachmentProgress) => cb(payload)
      ipcRenderer.on(CH.attachmentsProgress, listener)
      return () => {
        ipcRenderer.removeListener(CH.attachmentsProgress, listener)
      }
    },
    downloads: () => ipcRenderer.invoke(CH.attachmentsDownloads),
    cancelDownload: (attachmentId) => ipcRenderer.invoke(CH.attachmentsCancel, attachmentId),
    reveal: (attachmentId) => ipcRenderer.invoke(CH.attachmentsReveal, attachmentId),
    /** 清空已完成/已取消/失败的记录（进行中的不动） */
    clearDownloads: () => ipcRenderer.invoke(CH.attachmentsClearDownloads),
    onDownloads: (cb) => {
      const listener = (_event: unknown, payload: DownloadTask[]) => cb(payload)
      ipcRenderer.on(CH.attachmentsDownloads, listener)
      return () => {
        ipcRenderer.removeListener(CH.attachmentsDownloads, listener)
      }
    },
    list: (query) => ipcRenderer.invoke(CH.attachmentsList, query),
    download: (messageId, attachmentId) =>
      ipcRenderer.invoke(CH.attachmentsDownload, { messageId, attachmentId }),
    locate: (messageId, attachmentId, action) =>
      ipcRenderer.invoke(CH.attachmentsLocate, { messageId, attachmentId, action }),
    /** 删除本地副本（缓存目录），状态回到「未下载」；用户另存的文件保留 */
    remove: (messageId, attachmentId) =>
      ipcRenderer.invoke(CH.attachmentsDelete, { messageId, attachmentId }),
    batchDownload: (items) => ipcRenderer.invoke(CH.attachmentsBatchDownload, { items }),
    batchSave: (items) => ipcRenderer.invoke(CH.attachmentsBatchSave, { items }),
    batchRemove: (items) => ipcRenderer.invoke(CH.attachmentsBatchRemove, { items }),
    cancelBatch: (batchId) => ipcRenderer.invoke(CH.attachmentsBatchCancel, batchId),
    onBatch: (cb) => {
      const listener = (_event: unknown, payload: AttachmentBatchState) => cb(payload)
      ipcRenderer.on(CH.attachmentsBatch, listener)
      return () => {
        ipcRenderer.removeListener(CH.attachmentsBatch, listener)
      }
    },
    onState: (cb) => {
      const listener = (_event: unknown, payload: AttachmentStateEvent) => cb(payload)
      ipcRenderer.on(CH.attachmentsState, listener)
      return () => {
        ipcRenderer.removeListener(CH.attachmentsState, listener)
      }
    }
  },
  search: {
    query: (q, opts) => ipcRenderer.invoke(CH.searchQuery, { q, opts }),
    count: (q, opts) => ipcRenderer.invoke(CH.searchCount, { q, opts })
  },
  sync: {
    now: (accountId) => ipcRenderer.invoke(CH.syncNow, accountId),
    status: (accountId) => ipcRenderer.invoke(CH.syncStatus, accountId),
    overview: () => ipcRenderer.invoke(CH.syncOverview),
    reconnect: (accountId) => ipcRenderer.invoke(CH.syncReconnect, accountId),
    pauseFirstSync: (accountId) => ipcRenderer.invoke(CH.syncPauseFirst, accountId),
    resumeFirstSync: (accountId) => ipcRenderer.invoke(CH.syncResumeFirst, accountId),
    onEvent: (cb) => {
      const listener = (_event: unknown, payload: SyncEvent) => cb(payload)
      ipcRenderer.on(CH.syncEvent, listener)
      return () => {
        ipcRenderer.removeListener(CH.syncEvent, listener)
      }
    }
  },
  notify: {
    onOpen: (cb) => {
      const listener = (_event: unknown, messageId: string) => cb(messageId)
      ipcRenderer.on(CH.notifyOpen, listener)
      return () => {
        ipcRenderer.removeListener(CH.notifyOpen, listener)
      }
    }
  },
  settings: {
    get: () => ipcRenderer.invoke(CH.settingsGet),
    set: (patch) => ipcRenderer.invoke(CH.settingsSet, patch)
  },
  app: {
    getInfo: () => ipcRenderer.invoke(CH.appInfo),
    openExternal: (url) => ipcRenderer.invoke(CH.appOpenExternal, url),
    setChrome: (color) => ipcRenderer.invoke(CH.appChrome, color),
    minimizeWindow: () => ipcRenderer.invoke(CH.windowMinimize),
    toggleMaximizeWindow: () => ipcRenderer.invoke(CH.windowToggleMaximize),
    closeWindow: () => ipcRenderer.invoke(CH.windowClose),
    onMaximizeChange: (cb) => {
      const listener = (_event: unknown, maximized: boolean) => cb(maximized)
      ipcRenderer.on(CH.windowStateEvent, listener)
      void ipcRenderer.invoke(CH.windowStateGet).then((maximized: boolean) => cb(maximized))
      return () => {
        ipcRenderer.removeListener(CH.windowStateEvent, listener)
      }
    },
    logPath: () => ipcRenderer.invoke(CH.appLogPath),
    openLogFolder: () => ipcRenderer.invoke(CH.appOpenLogFolder)
  }
}

contextBridge.exposeInMainWorld("mail", api)
