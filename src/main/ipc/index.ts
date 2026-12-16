import { app, BrowserWindow, ipcMain, shell } from "electron"
import { z, type ZodType } from "zod"
import { CH } from "@shared/channels"
import { ipcError } from "@shared/errors"
import {
  accountCreateSchema,
  accountInputSchema,
  accountPatchSchema,
  archivePreviewSchema,
  archiveRuleInputSchema,
  attachmentBatchSchema,
  attachmentListQuerySchema,
  attachmentLocateSchema,
  attachmentRefSchema,
  idSchema,
  listQuerySchema,
  localFolderNameSchema,
  searchQuerySchema,
  settingsPatchSchema
} from "@shared/schema"
import type { Account, TestResult } from "@shared/types"
import { listAccounts, getAccount, createAccount, updateAccount, removeAccount } from "../db/accounts"
import { dropMessageCaches } from "../attachments"
import {
  batchDownloadAttachments,
  batchRemoveAttachments,
  batchSaveAttachments,
  cancelAttachmentBatch
} from "../attachment-batch"
import {
  saveAttachmentTo,
  previewAttachment,
  openAttachment,
  saveAllAttachments,
  locateAttachment,
  deleteAttachment
} from "../attachments-export"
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
  hasUnresolvedInlineImages,
  needsBody,
  listMessages,
  messageIdsInAccount,
  messageIdsInFolder,
  searchMessages,
  countSearchMessages,
  setFlagged,
  setRead,
  unreadCountsByFolder
} from "../db/messages"
import { getSettings, setSettings } from "../db/settings"
import { probeImap } from "../net/probe"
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
  saveArchiveRuleForAccount,
  archivePreviewForAccount,
  runArchiveNow,
  stopArchiveNow,
  notifyPrefetchSettingsChanged,
  emitSync
} from "../sync/manager"
import { logger } from "../log"

function windowOf(event: Electron.IpcMainInvokeEvent): BrowserWindow | null {
  const win = BrowserWindow.fromWebContents(event.sender)
  return win && !win.isDestroyed() ? win : null
}

/**
 * 入参一律先过 zod。失败抛 `code: message` 形式的 Error，
 * 渲染进程用 `parseIpcError` 拆出 code（见 src/renderer/src/lib/ipc.ts）。
 */
function parse<T>(schema: ZodType<T>, raw: unknown): T {
  const result = schema.safeParse(raw)
  if (!result.success) {
    throw ipcError("bad-request", result.error.issues.map((issue) => issue.message).join("; "))
  }
  return result.data
}

const readPayloadSchema = z.object({ ids: z.array(idSchema).min(1).max(500), read: z.boolean() })
const flagPayloadSchema = z.object({ ids: z.array(idSchema).min(1).max(500), flagged: z.boolean() })
const movePayloadSchema = z.object({
  ids: z.array(idSchema).min(1).max(500),
  targetFolderId: idSchema
})
const deletePayloadSchema = z.object({
  ids: z.array(idSchema).min(1).max(500),
  permanent: z.boolean().optional()
})
const updatePayloadSchema = z.object({ id: idSchema, patch: accountPatchSchema })

export function registerIpc(): void {
  ipcMain.handle(CH.appInfo, () => ({
    version: app.getVersion(),
    electron: process.versions.electron,
    platform: process.platform
  }))

  ipcMain.handle(CH.appOpenExternal, async (_event, raw: unknown) => {
    const url = parse(z.string().url().max(2048), raw)
    // 邮件里的链接：网页外链与 mailto/tel 交给系统；file:/javascript: 等一律拒绝
    if (!/^(https?:\/\/|mailto:|tel:)/i.test(url)) throw ipcError("bad-request", "仅允许 http/https/mailto/tel 链接")
    await shell.openExternal(url)
  })

  // 窗口是 frame: false 自绘标题栏，主题切换时只同步窗口底色，避免缩放/最小化动画闪白。
  ipcMain.handle(CH.appChrome, (event, raw: unknown) => {
    const { background } = parse(
      z.object({ background: z.string().regex(/^#[0-9a-fA-F]{6}$/), symbol: z.string().regex(/^#[0-9a-fA-F]{6}$/) }),
      raw
    )
    windowOf(event)?.setBackgroundColor(background)
  })

  // 同步状态面板：展示日志位置、在资源管理器里定位日志文件
  ipcMain.handle(CH.appLogPath, () => logger.transports.file.getFile().path)
  ipcMain.handle(CH.appOpenLogFolder, () => {
    const path = logger.transports.file.getFile().path
    if (!path) return false
    shell.showItemInFolder(path)
    return true
  })

  ipcMain.handle(CH.windowMinimize, (event) => windowOf(event)?.minimize())
  ipcMain.handle(CH.windowToggleMaximize, (event) => {
    const win = windowOf(event)
    if (!win) return
    if (win.isMaximized()) win.unmaximize()
    else win.maximize()
  })
  ipcMain.handle(CH.windowClose, (event) => windowOf(event)?.close())
  ipcMain.handle(CH.windowStateGet, (event) => windowOf(event)?.isMaximized() ?? false)

  ipcMain.handle(CH.accountsList, (): Account[] => listAccounts())

  // 表单里的「测试连接」：真实登录一次（verifyOnly），失败按 auth / tls / network 分类返回。
  ipcMain.handle(CH.accountsTest, async (_event, raw: unknown): Promise<TestResult> => {
    const input = accountInputSchema.safeParse(raw)
    if (!input.success) {
      return { ok: false, code: "bad-request", message: "请检查邮箱地址、主机与端口" }
    }
    return probeImap(input.data)
  })

  // 向导第一步之后的「保存前发现」：真实登录 + LIST/STATUS，不 SELECT、不拉邮件、不落库
  ipcMain.handle(CH.accountsDiscover, async (_event, raw: unknown) => {
    const input = accountInputSchema.safeParse(raw)
    if (!input.success) {
      return { ok: false, code: "bad-request", message: "请检查邮箱地址、主机与端口" }
    }
    return discoverImap(input.data)
  })

  ipcMain.handle(CH.accountsCreate, async (_event, raw: unknown) => {
    const input = parse(accountCreateSchema, raw)
    const account = await createAccount(input)
    // 向导里刚发现过文件夹：先把清单落库，侧栏立刻建树，勾选也直接生效
    const discovered = takeDiscovery(input)
    if (discovered) seedDiscoveredFolders(account.id, discovered, input.enabledPaths)
    // 新账户立刻开始首轮同步，UI 不用手动点
    startAccountSync(account.id)
    return account
  })

  ipcMain.handle(CH.accountsUpdate, async (_event, raw: unknown) => {
    const { id, patch } = parse(updatePayloadSchema, raw)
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
        console.error("[ipc] restart sync after account update failed", error)
      }
    }
    return account
  })

  ipcMain.handle(CH.accountsRemove, async (_event, raw: unknown) => {
    const id = parse(idSchema, raw)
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

  ipcMain.handle(CH.foldersList, (_event, raw: unknown) => listFolders(parse(idSchema.optional(), raw)))

  // 扫描服务器文件夹（顺带写库），给「选择文件夹」弹窗用
  ipcMain.handle(CH.foldersScan, (_event, raw: unknown) => scanFolders(parse(idSchema, raw)))

  ipcMain.handle(CH.foldersSetEnabled, (_event, rawAccount: unknown, rawPaths: unknown) => {
    const accountId = parse(idSchema, rawAccount)
    const paths = parse(z.array(z.string().max(1024)).max(5000), rawPaths)
    setFolderSelection(accountId, paths)
    const folders = listFolders(accountId)
    // 新勾选的文件夹要立刻开始同步；不阻塞弹窗返回
    void syncNow(accountId).catch(() => undefined)
    return folders
  })

  // 侧栏自建文件夹拖拽排序：只改本地 sort_order，不联网
  ipcMain.handle(CH.foldersReorder, (_event, raw: unknown) => {
    const ids = parse(z.array(idSchema).max(500), raw)
    reorderCustomFolders(ids)
  })

  // 文件夹右键：整箱标已读 / 清空（永久）。
  ipcMain.handle(CH.foldersMarkRead, (_event, raw: unknown) => markFolderRead(parse(idSchema, raw)))
  ipcMain.handle(CH.foldersEmpty, (_event, raw: unknown) => emptyFolder(parse(idSchema, raw)))
  ipcMain.handle(CH.foldersTrashAll, (_event, raw: unknown) => trashAllFolder(parse(idSchema, raw)))
  ipcMain.handle(CH.foldersEmptyLocal, (_event, raw: unknown) => emptyLocalFolder(parse(idSchema, raw)))
  ipcMain.handle(CH.foldersEmptyStop, (_event, raw: unknown) => stopEmptyFolder(parse(idSchema, raw)))
  // 邮箱管理：按文件夹统计邮件数 / 正文体积（只读，纯本地 SQL）
  ipcMain.handle(CH.foldersUsage, (_event, raw: unknown) => folderUsage(parse(idSchema, raw)))
  ipcMain.handle(CH.foldersLocal, () => listLocalFolders())
  ipcMain.handle(CH.foldersEnsureArchive, (_event, raw: unknown) => {
    const account = getAccount(parse(idSchema, raw))
    return account ? ensureArchiveFolder(account) : null
  })
  ipcMain.handle(CH.foldersCreateLocal, (_event, raw: unknown) =>
    createLocalFolder(parse(localFolderNameSchema, raw))
  )
  ipcMain.handle(CH.foldersRenameLocal, (_event, rawId: unknown, rawName: unknown) =>
    renameLocalFolder(parse(idSchema, rawId), parse(localFolderNameSchema, rawName))
  )
  ipcMain.handle(CH.foldersDeleteLocal, (_event, raw: unknown) => {
    const id = parse(idSchema, raw)
    // 附件缓存按 messageId 建目录：先取 id，删完再清目录
    const cached = messageIdsInFolder(id)
    const result = deleteLocalFolder(id)
    dropMessageCaches(cached)
    // 删除本地文件夹会连带删邮件与附件，附件管理页需要刷新
    emitSync({ type: "messages", accountId: LOCAL_ACCOUNT_ID, folderId: "", added: 0 })
    return result
  })

  // 自动存档（本地归档）：规则存 setting 表，跑一轮会先缓存正文与附件、再删服务器副本
  ipcMain.handle(CH.archiveRule, (_event, raw: unknown) => archiveRule(parse(idSchema, raw)))
  ipcMain.handle(CH.archiveSave, (_event, rawAccount: unknown, rawRule: unknown) => {
    const accountId = parse(idSchema, rawAccount)
    const rule = parse(archiveRuleInputSchema, rawRule)
    return saveArchiveRuleForAccount(accountId, rule)
  })
  ipcMain.handle(CH.archivePreview, (_event, rawAccount: unknown, rawRule: unknown) => {
    const accountId = parse(idSchema, rawAccount)
    const rule = parse(archivePreviewSchema, rawRule)
    return archivePreviewForAccount(accountId, rule)
  })
  ipcMain.handle(CH.archiveRun, (_event, raw: unknown) => runArchiveNow(parse(idSchema, raw)))
  ipcMain.handle(CH.archiveStop, (_event, raw: unknown) => stopArchiveNow(parse(idSchema, raw)))

  ipcMain.handle(CH.messagesList, (_event, raw: unknown) => {
    const query = parse(listQuerySchema, raw)
    return listMessages(query.folderId)
  })

  // 正文懒加载：库里没有就回源头拉一次（PRD 7.6）。
  // 打开邮件不再预取附件（2026-12-01）：附件只在收到新邮件时自动下载，或用户手动保存/预览时按需下载。
  ipcMain.handle(CH.messagesGet, async (_event, raw: unknown) => {
    const id = parse(idSchema, raw)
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
  ipcMain.handle(CH.messagesSummary, (_event, raw: unknown) =>
    getMessageSummary(parse(idSchema, raw))
  )

  // 本地先落地（界面立刻变），再推服务器；断线时进队列，下次对账前补发
  ipcMain.handle(CH.messagesSetRead, (_event, raw: unknown) => {
    const payload = parse(readPayloadSchema, raw)
    setRead(payload.ids, payload.read)
    markReadRemote(payload.ids, payload.read)
  })

  ipcMain.handle(CH.messagesMove, async (_event, raw: unknown) => {
    const payload = parse(movePayloadSchema, raw)
    return moveMessages(payload.ids, payload.targetFolderId)
  })

  ipcMain.handle(CH.messagesCopy, async (_event, raw: unknown) => {
    const payload = parse(movePayloadSchema, raw)
    return copyMessages(payload.ids, payload.targetFolderId)
  })

  ipcMain.handle(CH.messagesDelete, async (_event, raw: unknown) => {
    const payload = parse(deletePayloadSchema, raw)
    return deleteMessages(payload.ids, payload.permanent ?? false)
  })

  ipcMain.handle(CH.messagesSetFlagged, (_event, raw: unknown) => {
    const payload = parse(flagPayloadSchema, raw)
    setFlagged(payload.ids, payload.flagged)
  })

  ipcMain.handle(CH.messagesUnreadCounts, () => unreadCountsByFolder())

  // 附件不落库，点保存时才回 IMAP 取那一段（PRD FR-04.5）；文件侧逻辑在 attachments-export.ts
  ipcMain.handle(CH.attachmentsSave, async (event, raw: unknown) => {
    const { messageId, attachmentId } = parse(attachmentRefSchema, raw)
    return saveAttachmentTo(windowOf(event), messageId, attachmentId)
  })

  ipcMain.handle(CH.attachmentsPreview, async (_event, raw: unknown) => {
    const { messageId, attachmentId } = parse(attachmentRefSchema, raw)
    return previewAttachment(messageId, attachmentId)
  })

  ipcMain.handle(CH.attachmentsOpen, async (_event, raw: unknown) => {
    const { messageId, attachmentId } = parse(attachmentRefSchema, raw)
    return openAttachment(messageId, attachmentId)
  })

  ipcMain.handle(CH.attachmentsSaveAll, async (event, raw: unknown) => {
    const messageId = parse(idSchema, raw)
    return saveAllAttachments(windowOf(event), messageId)
  })

  ipcMain.handle(CH.attachmentsDownloads, () => listAttachmentDownloads())
  ipcMain.handle(CH.attachmentsClearDownloads, () => clearAttachmentDownloads())
  ipcMain.handle(CH.attachmentsCancel, (_event, raw: unknown) =>
    cancelAttachmentDownload(parse(idSchema, raw))
  )
  ipcMain.handle(CH.attachmentsReveal, (_event, raw: unknown) => revealAttachment(parse(idSchema, raw)))

  // 附件管理页：分页查询（只含启用文件夹）+ 按需下载 + 定位本地文件
  ipcMain.handle(CH.attachmentsList, (_event, raw: unknown) =>
    listAttachments(parse(attachmentListQuerySchema, raw))
  )
  ipcMain.handle(CH.attachmentsDownload, (_event, raw: unknown) => {
    const { messageId, attachmentId } = parse(attachmentRefSchema, raw)
    return cacheAttachment(messageId, attachmentId)
  })
  ipcMain.handle(CH.attachmentsLocate, async (_event, raw: unknown) => {
    const { messageId, attachmentId, action } = parse(attachmentLocateSchema, raw)
    return locateAttachment(messageId, attachmentId, action)
  })
  ipcMain.handle(CH.attachmentsDelete, async (_event, raw: unknown) => {
    const { messageId, attachmentId } = parse(attachmentRefSchema, raw)
    return deleteAttachment(messageId, attachmentId)
  })
  ipcMain.handle(CH.attachmentsBatchDownload, (_event, raw: unknown) => {
    const { items } = parse(attachmentBatchSchema, raw)
    return batchDownloadAttachments(items)
  })
  ipcMain.handle(CH.attachmentsBatchSave, (event, raw: unknown) => {
    const { items } = parse(attachmentBatchSchema, raw)
    return batchSaveAttachments(windowOf(event), items)
  })
  ipcMain.handle(CH.attachmentsBatchRemove, (_event, raw: unknown) => {
    const { items } = parse(attachmentBatchSchema, raw)
    return batchRemoveAttachments(items)
  })
  ipcMain.handle(CH.attachmentsBatchCancel, (_event, raw: unknown) =>
    cancelAttachmentBatch(parse(idSchema, raw))
  )

  ipcMain.handle(CH.searchQuery, (_event, raw: unknown) => {
    const { q, opts } = parse(searchQuerySchema, raw)
    return searchMessages(q, opts)
  })
  ipcMain.handle(CH.searchCount, (_event, raw: unknown) => {
    const { q, opts } = parse(searchQuerySchema, raw)
    return countSearchMessages(q, opts)
  })

  ipcMain.handle(CH.syncNow, async (_event, raw: unknown) => {
    await syncNow(parse(idSchema.optional(), raw))
  })
  ipcMain.handle(CH.syncStatus, (_event, raw: unknown) => syncStatus(parse(idSchema.optional(), raw)))
  ipcMain.handle(CH.syncOverview, () => syncOverview())
  ipcMain.handle(CH.syncReconnect, (_event, raw: unknown) => reconnectAccount(parse(idSchema, raw)))
  ipcMain.handle(CH.syncPauseFirst, (_event, raw: unknown) => pauseFirstSync(parse(idSchema, raw)))
  ipcMain.handle(CH.syncResumeFirst, (_event, raw: unknown) => resumeFirstSync(parse(idSchema, raw)))

  ipcMain.handle(CH.settingsGet, () => getSettings())
  ipcMain.handle(CH.settingsSet, (_event, raw: unknown) => {
    const next = setSettings(parse(settingsPatchSchema, raw))
    // 自动下载开关 / 大小上限变化后，待预取队列里被跳过的附件立刻重新判断（S4）
    notifyPrefetchSettingsChanged()
    return next
  })
}
