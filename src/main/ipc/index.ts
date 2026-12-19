import { app, BrowserWindow, shell } from "electron"
import { ipcError } from "@shared/errors"
import { accountInputSchema } from "@shared/schema"
import type { Account, TestResult } from "@shared/types"
import { listAccounts, getAccount, createAccount, updateAccount, removeAccount } from "../db/accounts"
import { dropMessageCaches } from "../attachments"
import {
  batchDownloadAttachments,
  batchRemoveAttachments,
  batchSaveAttachments,
  cancelAttachmentBatch,
  saveAttachmentTo,
  previewAttachment,
  openAttachment,
  saveAllAttachments,
  locateAttachment,
  deleteAttachment
} from "../attachments-runtime"
import {
  LOCAL_ACCOUNT_ID,
  listFolders,
  createLocalFolder,
  deleteLocalFolder,
  ensureArchiveFolder,
  listLocalFolders,
  renameLocalFolder,
  reorderCustomFolders,
  seedDiscoveredFolders,
  setFolderSelection
} from "../db/folders"
import {
  folderUsage,
  getMessage,
  getMessageSummary,
  listMessages,
  messageIdsInAccount,
  messageIdsInFolder,
  setFlagged,
  setRead,
  unreadCountsByFolder
} from "../db/messages"
import { hasUnresolvedInlineImages, needsBody } from "../db/message-body"
import { countSearchMessages, searchMessages } from "../db/search"
import { getSettings, setSettings } from "../db/settings"
import { probeImap } from "../net/probe"
import { devResetFirstSync } from "../dev-actions"
import { discoverImap, takeDiscovery } from "../net/discovery"
import { refreshTrayTooltip } from "../tray"
import {
  cancelAttachmentDownload,
  clearAttachmentDownloads,
  listAttachmentDownloads,
  revealAttachment,
  loadMessageBody,
  markReadRemote,
  markFolderRead,
  emptyFolder,
  emptyLocalFolder,
  stopEmptyFolder,
  trashAllFolder,
  moveMessages,
  copyMessages,
  deleteMessages,
  scanFolders,
  startAccountSync,
  stopAccountSync,
  stopAccountSyncAndWait,
  reconnectAccount,
  pauseFirstSync,
  resumeFirstSync,
  syncNow,
  cacheAttachment,
  listAttachments,
  syncOverview,
  syncStatus,
  archiveRule,
  archiveStateForAccount,
  saveArchiveRuleForAccount,
  archivePreviewForAccount,
  runArchiveNow,
  stopArchiveNow,
  notifyPrefetchSettingsChanged,
  emitSync
} from "../sync/manager"
import { logger } from "../log"
import { handle } from "./handle"

function windowOf(event: Electron.IpcMainInvokeEvent): BrowserWindow | null {
  const win = BrowserWindow.fromWebContents(event.sender)
  return win && !win.isDestroyed() ? win : null
}

/**
 * 入参先按 `src/shared/contract.ts` 的 schema 校验（见 ./handle.ts），
 * 失败统一抛 `bad-request`，渲染进程用 `parseIpcError` 拆出 code。
 */
export function registerIpc(): void {
  handle("appInfo", () => ({
    version: app.getVersion(),
    electron: process.versions.electron,
    platform: process.platform
  }))

  handle("appOpenExternal", async (url) => {
    // 邮件里的链接：网页外链与 mailto/tel 交给系统；file:/javascript: 等一律拒绝
    if (!/^(https?:\/\/|mailto:|tel:)/i.test(url)) throw ipcError("bad-request", "仅允许 http/https/mailto/tel 链接")
    await shell.openExternal(url)
  })

  // 窗口是 frame: false 自绘标题栏，主题切换时只同步窗口底色，避免缩放/最小化动画闪白。
  handle("appChrome", ({ background }, event) => {
    windowOf(event)?.setBackgroundColor(background)
  })

  // 同步状态面板：展示日志位置、在资源管理器里定位日志文件
  handle("appLogPath", () => logger.transports.file.getFile().path)
  handle("appOpenLogFolder", () => {
    const path = logger.transports.file.getFile().path
    if (!path) return false
    shell.showItemInFolder(path)
    return true
  })

  handle("windowMinimize", (_payload, event) => windowOf(event)?.minimize())
  handle("windowToggleMaximize", (_payload, event) => {
    const win = windowOf(event)
    if (!win) return
    if (win.isMaximized()) win.unmaximize()
    else win.maximize()
  })
  handle("windowClose", (_payload, event) => windowOf(event)?.close())
  handle("windowStateGet", (_payload, event) => windowOf(event)?.isMaximized() ?? false)

  handle("accountsList", (): Account[] => listAccounts())

  // 表单里的「测试连接」：真实登录一次（verifyOnly），失败按 auth / tls / network 分类返回。
  handle("accountsTest", (raw): TestResult | Promise<TestResult> => {
    const input = accountInputSchema.safeParse(raw)
    if (!input.success) {
      return { ok: false, code: "bad-request", message: "请检查邮箱地址、主机与端口" }
    }
    return probeImap(input.data)
  })

  // 向导第一步之后的「保存前发现」：真实登录 + LIST/STATUS，不 SELECT、不拉邮件、不落库
  handle("accountsDiscover", (raw) => {
    const input = accountInputSchema.safeParse(raw)
    if (!input.success) {
      return { ok: false, code: "bad-request", message: "请检查邮箱地址、主机与端口" }
    }
    return discoverImap(input.data)
  })

  handle("accountsCreate", async (input) => {
    const account = await createAccount(input)
    // 向导里刚发现过文件夹：先把清单落库，侧栏立刻建树，勾选也直接生效
    const discovered = takeDiscovery(input)
    if (discovered) seedDiscoveredFolders(account.id, discovered, input.enabledPaths)
    // 新账户立刻开始首轮同步，UI 不用手动点
    startAccountSync(account.id)
    return account
  })

  handle("accountsUpdate", async ({ id, patch }) => {
    const account = await updateAccount(id, patch)
    // 只改了显示名就不用重连；连服务器的参数变了才重启这家的同步，让新凭据/主机立刻生效
    const reconnect =
      patch.email !== undefined ||
      patch.imapHost !== undefined ||
      patch.imapPort !== undefined ||
      patch.security !== undefined ||
      patch.username !== undefined ||
      patch.password !== undefined
    if (reconnect) {
      stopAccountSync(id)
      try {
        startAccountSync(id)
      } catch (error) {
        logger.error("[ipc] restart sync after account update failed", error)
      }
    }
    return account
  })

  handle("accountsRemove", async (id) => {
    // 先停同步并等当前队列/回溯收尾，避免删库后引擎还在写（只留外键报错日志）
    await stopAccountSyncAndWait(id)
    // 账户删除靠外键级联清库，不会经过引擎的删除路径：先记下 id，删完再清附件缓存
    const cached = messageIdsInAccount(id)
    try {
      await removeAccount(id)
    } catch (error) {
      // 删除失败（例如本地账户不允许删）：账户还在，把同步恢复回来，别留下「僵尸账户」
      startAccountSync(id)
      throw error
    }
    dropMessageCaches(cached)
    // 删除后没有新的 sync 事件，托盘未读数要靠这里立刻刷新
    refreshTrayTooltip()
  })

  handle("foldersList", (accountId) => listFolders(accountId))

  // 扫描服务器文件夹（顺带写库），给「选择文件夹」弹窗用
  handle("foldersScan", (accountId) => scanFolders(accountId))

  handle("foldersSetEnabled", ({ accountId, paths }) => {
    setFolderSelection(accountId, paths)
    const folders = listFolders(accountId)
    // 新勾选的文件夹要立刻开始同步；不阻塞弹窗返回
    void syncNow(accountId).catch(() => undefined)
    return folders
  })

  // 侧栏自建文件夹拖拽排序：只改本地 sort_order，不联网
  handle("foldersReorder", (ids) => {
    reorderCustomFolders(ids)
  })

  // 文件夹右键：整箱标已读 / 清空（永久）。
  handle("foldersMarkRead", (folderId) => markFolderRead(folderId))
  handle("foldersEmpty", (folderId) => emptyFolder(folderId))
  handle("foldersTrashAll", (folderId) => trashAllFolder(folderId))
  handle("foldersEmptyLocal", (folderId) => emptyLocalFolder(folderId))
  handle("foldersEmptyStop", (folderId) => stopEmptyFolder(folderId))
  // 邮箱管理：按文件夹统计邮件数 / 正文体积（只读，纯本地 SQL）
  handle("foldersUsage", (accountId) => folderUsage(accountId))
  handle("foldersLocal", () => listLocalFolders())
  handle("foldersEnsureArchive", (accountId) => {
    const account = getAccount(accountId)
    return account ? ensureArchiveFolder(account) : null
  })
  handle("foldersCreateLocal", (name) => createLocalFolder(name))
  handle("foldersRenameLocal", ({ id, name }) => renameLocalFolder(id, name))
  handle("foldersDeleteLocal", (id) => {
    // 附件缓存按 messageId 建目录：先取 id，删完再清目录
    const cached = messageIdsInFolder(id)
    const result = deleteLocalFolder(id)
    dropMessageCaches(cached)
    // 删除本地文件夹会连带删邮件与附件，附件管理页需要刷新
    emitSync({ type: "messages", accountId: LOCAL_ACCOUNT_ID, folderId: "", added: 0 })
    return result
  })

  // 自动存档（本地归档）：规则存 setting 表，跑一轮会先缓存正文与附件、再删服务器副本
  handle("archiveRule", (accountId) => archiveRule(accountId))
  handle("archiveSave", ({ accountId, rule }) => saveArchiveRuleForAccount(accountId, rule))
  handle("archivePreview", ({ accountId, rule }) => archivePreviewForAccount(accountId, rule))
  handle("archiveRun", (accountId) => runArchiveNow(accountId))
  handle("archiveStop", (accountId) => stopArchiveNow(accountId))
  handle("archiveState", (accountId) => archiveStateForAccount(accountId))

  handle("messagesList", ({ folderId }) => listMessages(folderId))

  // 正文懒加载：库里没有就回源头拉一次（PRD 7.6）。
  // 打开邮件不再预取附件（2026-12-01）：附件只在收到新邮件时自动下载，或用户手动保存/预览时按需下载。
  handle("messagesGet", async (id) => {
    const detail = getMessage(id)
    if (!needsBody(id)) {
      // 正文在库里但 HTML 还残留 cid:（当初某张内嵌图没取到）：补一次再返回，
      // 只补 image part，不动正文与附件表。
      if (hasUnresolvedInlineImages(id)) {
        const loaded = await loadMessageBody(id)
        return loaded ? getMessage(id) : detail
      }
      return detail
    }
    const loaded = await loadMessageBody(id)
    return loaded ? getMessage(id) : detail
  })

  // 附件管理页「打开所属邮件」：只取摘要，不为一封跨文件夹的信读整段 body_html
  handle("messagesSummary", (id) => getMessageSummary(id))

  // 本地先落地（界面立刻变），再推服务器；断线时进队列，下次对账前补发
  handle("messagesSetRead", ({ ids, read }) => {
    setRead(ids, read)
    markReadRemote(ids, read)
  })

  handle("messagesMove", ({ ids, targetFolderId }) => moveMessages(ids, targetFolderId))
  handle("messagesCopy", ({ ids, targetFolderId }) => copyMessages(ids, targetFolderId))
  handle("messagesDelete", ({ ids, permanent }) => deleteMessages(ids, permanent ?? false))

  handle("messagesSetFlagged", ({ ids, flagged }) => {
    setFlagged(ids, flagged)
  })

  handle("messagesUnreadCounts", () => unreadCountsByFolder())

  // 附件不落库，点保存时才回 IMAP 取那一段（PRD FR-04.5）；文件侧逻辑在 attachments-export.ts
  handle("attachmentsSave", ({ messageId, attachmentId }, event) =>
    saveAttachmentTo(windowOf(event), messageId, attachmentId)
  )

  handle("attachmentsPreview", ({ messageId, attachmentId }) =>
    previewAttachment(messageId, attachmentId)
  )

  handle("attachmentsOpen", ({ messageId, attachmentId }) => openAttachment(messageId, attachmentId))

  handle("attachmentsSaveAll", (messageId, event) =>
    saveAllAttachments(windowOf(event), messageId)
  )

  handle("attachmentsDownloads", () => listAttachmentDownloads())
  handle("attachmentsClearDownloads", () => clearAttachmentDownloads())
  handle("attachmentsCancel", (attachmentId) => cancelAttachmentDownload(attachmentId))
  handle("attachmentsReveal", (attachmentId) => revealAttachment(attachmentId))

  // 附件管理页：分页查询（只含启用文件夹）+ 按需下载 + 定位本地文件
  handle("attachmentsList", (query) => listAttachments(query))
  handle("attachmentsDownload", ({ messageId, attachmentId }) =>
    cacheAttachment(messageId, attachmentId)
  )
  handle("attachmentsLocate", ({ messageId, attachmentId, action }) =>
    locateAttachment(messageId, attachmentId, action)
  )
  handle("attachmentsDelete", ({ messageId, attachmentId }) =>
    deleteAttachment(messageId, attachmentId)
  )
  handle("attachmentsBatchDownload", ({ items }) => batchDownloadAttachments(items))
  handle("attachmentsBatchSave", ({ items }, event) =>
    batchSaveAttachments(windowOf(event), items)
  )
  handle("attachmentsBatchRemove", ({ items }) => batchRemoveAttachments(items))
  handle("attachmentsBatchCancel", (batchId) => cancelAttachmentBatch(batchId))

  handle("searchQuery", ({ q, opts }) => searchMessages(q, opts))
  handle("searchCount", ({ q, opts }) => countSearchMessages(q, opts))

  handle("syncNow", async (accountId) => {
    await syncNow(accountId)
  })
  handle("syncStatus", (accountId) => syncStatus(accountId))
  handle("syncOverview", () => syncOverview())
  handle("syncReconnect", (accountId) => reconnectAccount(accountId))
  handle("syncPauseFirst", (accountId) => pauseFirstSync(accountId))
  handle("syncResumeFirst", (accountId) => {
    resumeFirstSync(accountId)
  })
  // dev-only：首次同步重置工具；构建期门控，生产构建整段不进入产物且不注册该通道
  if (import.meta.env.DEV) {
    handle("devResetFirstSync", (accountId) => devResetFirstSync(accountId))
  }

  handle("settingsGet", () => getSettings())
  handle("settingsSet", (patch) => {
    const next = setSettings(patch)
    // 自动下载开关 / 大小上限变化后，待预取队列里被跳过的附件立刻重新判断（S4）
    notifyPrefetchSettingsChanged()
    return next
  })
}
