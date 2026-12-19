import { contextBridge, ipcRenderer } from "electron"
import { CH } from "@shared/channels"
import type {
  EventKey,
  EventPayload,
  InvokeKey,
  InvokePayload,
  InvokeResult
} from "@shared/contract"
import type { MailApi } from "@shared/types"

type InvokeCallArgs<K extends InvokeKey> = undefined extends InvokePayload<K>
  ? [payload?: InvokePayload<K>]
  : [payload: InvokePayload<K>]

/** 按契约表发起 invoke：通道名与 payload 类型由 `@shared/contract` 约束。 */
function invoke<K extends InvokeKey>(key: K, ...args: InvokeCallArgs<K>): Promise<InvokeResult<K>> {
  return ipcRenderer.invoke(CH[key], args[0]) as Promise<InvokeResult<K>>
}

/** 订阅主进程推送：返回取消订阅函数，监听器样板集中在这里。 */
function subscribe<K extends EventKey>(
  key: K,
  cb: (payload: EventPayload<K>) => void
): () => void {
  const listener = (_event: unknown, payload: EventPayload<K>) => cb(payload)
  const wrapped = listener as Parameters<typeof ipcRenderer.on>[1]
  ipcRenderer.on(CH[key], wrapped)
  return () => {
    ipcRenderer.removeListener(CH[key], wrapped)
  }
}

const api: MailApi = {
  accounts: {
    list: () => invoke("accountsList"),
    test: (input) => invoke("accountsTest", input),
    discover: (input) => invoke("accountsDiscover", input),
    create: (input) => invoke("accountsCreate", input),
    update: (id, patch) => invoke("accountsUpdate", { id, patch }),
    remove: (id) => invoke("accountsRemove", id)
  },
  folders: {
    list: (accountId) => invoke("foldersList", accountId),
    scan: (accountId) => invoke("foldersScan", accountId),
    setEnabled: (accountId, paths) => invoke("foldersSetEnabled", { accountId, paths }),
    reorder: (ids) => invoke("foldersReorder", ids),
    markRead: (folderId) => invoke("foldersMarkRead", folderId),
    empty: (folderId) => invoke("foldersEmpty", folderId),
    trashAll: (folderId) => invoke("foldersTrashAll", folderId),
    emptyLocal: (folderId) => invoke("foldersEmptyLocal", folderId),
    stopEmpty: (folderId) => invoke("foldersEmptyStop", folderId),
    onEmptyProgress: (cb) => subscribe("foldersEmptyProgress", cb),
    usage: (accountId) => invoke("foldersUsage", accountId),
    local: () => invoke("foldersLocal"),
    ensureArchive: (accountId) => invoke("foldersEnsureArchive", accountId),
    createLocal: (name) => invoke("foldersCreateLocal", name),
    renameLocal: (id, name) => invoke("foldersRenameLocal", { id, name }),
    deleteLocal: (id) => invoke("foldersDeleteLocal", id)
  },
  archive: {
    rule: (accountId) => invoke("archiveRule", accountId),
    saveRule: (accountId, rule) => invoke("archiveSave", { accountId, rule }),
    preview: (accountId, rule) => invoke("archivePreview", { accountId, rule }),
    run: (accountId) => invoke("archiveRun", accountId),
    stop: (accountId) => invoke("archiveStop", accountId),
    state: (accountId) => invoke("archiveState", accountId),
    onProgress: (cb) => subscribe("archiveProgress", cb)
  },
  messages: {
    list: (folderId) => invoke("messagesList", { folderId }),
    get: (id) => invoke("messagesGet", id),
    summary: (id) => invoke("messagesSummary", id),
    setRead: (ids, read) => invoke("messagesSetRead", { ids, read }),
    setFlagged: (ids, flagged) => invoke("messagesSetFlagged", { ids, flagged }),
    move: (ids, targetFolderId) => invoke("messagesMove", { ids, targetFolderId }),
    copy: (ids, targetFolderId) => invoke("messagesCopy", { ids, targetFolderId }),
    remove: (ids, permanent) => invoke("messagesDelete", { ids, permanent }),
    unreadCounts: () => invoke("messagesUnreadCounts")
  },
  attachments: {
    save: (messageId, attachmentId) => invoke("attachmentsSave", { messageId, attachmentId }),
    saveAll: (messageId) => invoke("attachmentsSaveAll", messageId),
    preview: (messageId, attachmentId) => invoke("attachmentsPreview", { messageId, attachmentId }),
    open: (messageId, attachmentId) => invoke("attachmentsOpen", { messageId, attachmentId }),
    onProgress: (cb) => subscribe("attachmentsProgress", cb),
    downloads: () => invoke("attachmentsDownloads"),
    cancelDownload: (attachmentId) => invoke("attachmentsCancel", attachmentId),
    reveal: (attachmentId) => invoke("attachmentsReveal", attachmentId),
    clearDownloads: () => invoke("attachmentsClearDownloads"),
    onDownloads: (cb) => subscribe("attachmentsDownloads", cb),
    list: (query) => invoke("attachmentsList", query),
    download: (messageId, attachmentId) =>
      invoke("attachmentsDownload", { messageId, attachmentId }),
    locate: (messageId, attachmentId, action) =>
      invoke("attachmentsLocate", { messageId, attachmentId, action }),
    remove: (messageId, attachmentId) =>
      invoke("attachmentsDelete", { messageId, attachmentId }),
    batchDownload: (items) => invoke("attachmentsBatchDownload", { items }),
    batchSave: (items) => invoke("attachmentsBatchSave", { items }),
    batchRemove: (items) => invoke("attachmentsBatchRemove", { items }),
    cancelBatch: (batchId) => invoke("attachmentsBatchCancel", batchId),
    onBatch: (cb) => subscribe("attachmentsBatch", cb),
    onState: (cb) => subscribe("attachmentsState", cb)
  },
  search: {
    query: (q, opts) => invoke("searchQuery", { q, opts }),
    count: (q, opts) => invoke("searchCount", { q, opts })
  },
  sync: {
    now: (accountId) => invoke("syncNow", accountId),
    status: (accountId) => invoke("syncStatus", accountId),
    overview: () => invoke("syncOverview"),
    reconnect: (accountId) => invoke("syncReconnect", accountId),
    pauseFirstSync: (accountId) => invoke("syncPauseFirst", accountId),
    resumeFirstSync: (accountId) => invoke("syncResumeFirst", accountId),
    ...(import.meta.env.DEV
      ? {
          devResetFirstSync: (accountId: string) => invoke("devResetFirstSync", accountId)
        }
      : ({} as Pick<MailApi["sync"], "devResetFirstSync">)),
    onEvent: (cb) => subscribe("syncEvent", cb)
  },
  notify: {
    onOpen: (cb) => subscribe("notifyOpen", cb)
  },
  settings: {
    get: () => invoke("settingsGet"),
    set: (patch) => invoke("settingsSet", patch)
  },
  app: {
    getInfo: () => invoke("appInfo"),
    openExternal: (url) => invoke("appOpenExternal", url),
    setChrome: (color) => invoke("appChrome", color),
    minimizeWindow: () => invoke("windowMinimize"),
    toggleMaximizeWindow: () => invoke("windowToggleMaximize"),
    closeWindow: () => invoke("windowClose"),
    onMaximizeChange: (cb) => {
      const unsubscribe = subscribe("windowStateEvent", cb)
      void invoke("windowStateGet").then((maximized) => cb(maximized))
      return unsubscribe
    },
    logPath: () => invoke("appLogPath"),
    openLogFolder: () => invoke("appOpenLogFolder")
  }
}

contextBridge.exposeInMainWorld("mail", api)
