import { logger } from "../log"
import { BrowserWindow, shell } from "electron"
import { CH } from "@shared/channels"
import { ipcError } from "@shared/errors"
import { existsSync } from "node:fs"
import { access } from "node:fs/promises"
import type {
  AttachmentListItem,
  AttachmentListQuery,
  AttachmentProgress,
  AttachmentStateEvent,
  DownloadTask,
  Folder,
  SyncEvent,
  SyncOverview,
  SyncState,
  SyncStatus
} from "@shared/types"
import { listAccounts } from "../db/accounts"
import { getFolder, listFolders } from "../db/folders"
import { getAttachment, getMessageLocator } from "../db/messages"
import { clearAttachmentCached, listAttachments as queryAttachments } from "../db/attachments"
import { attachmentCachePath, cachedFile, type CachedAttachment } from "../attachments"
import { SyncEngine } from "./engine"

const engines = new Map<string, SyncEngine>()

type SyncListener = (event: SyncEvent) => void
const listeners = new Set<SyncListener>()

/** 主进程内部订阅（托盘、通知）：与渲染层共用同一批事件，避免各写一套轮询。 */
export function onSyncEvent(listener: SyncListener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** 所有同步事件统一从这里广播，渲染层只订阅一个 channel。 */
export function emitSync(event: SyncEvent): void {
  for (const listener of listeners) {
    try {
      listener(event)
    } catch (error) {
      logger.error("[sync] listener failed", String(error))
    }
  }
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(CH.syncEvent, event)
  }
}

function engineFor(accountId: string): SyncEngine | null {
  const cached = engines.get(accountId)
  if (cached) return cached
  const account = listAccounts().find((item) => item.id === accountId)
  if (!account) return null
  const engine = new SyncEngine(account, {
    emit: emitSync,
    emitAttachmentState: broadcastAttachmentState,
    emitAttachmentProgress: broadcastAttachmentProgress
  })
  engines.set(accountId, engine)
  return engine
}

/** 附件状态广播（附件管理页）：所有窗口都收，渲染层按 attachmentId 合并。 */
export function broadcastAttachmentState(event: AttachmentStateEvent): void {
  recordTransferState(event)
  emitDownloads()
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(CH.attachmentsState, event)
  }
}

/** 附件进度广播：预取进度与手动下载共用同一通道，靠 source 区分。 */
export function broadcastAttachmentProgress(progress: AttachmentProgress): void {
  recordTransferProgress(progress)
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(CH.attachmentsProgress, progress)
  }
}

/** 启动时把所有已配置账户拉起来（缺授权码的会停在 error，不影响别的账户）。 */
export function startSync(): void {
  for (const account of listAccounts()) void engineFor(account.id)?.start().catch(() => undefined)
}

export function startAccountSync(accountId: string): void {
  void engineFor(accountId)?.start().catch(() => undefined)
}

export function stopAccountSync(accountId: string): void {
  const engine = engines.get(accountId)
  if (!engine) return
  engine.stop()
  engines.delete(accountId)
}

/** 「同步状态」面板：重连某个账户（error / disconnected 时用）。 */
export function reconnectAccount(accountId: string): boolean {
  stopAccountSync(accountId)
  startAccountSync(accountId)
  return true
}

/** 「同步状态」面板：全量只读快照。只读内存与本地库，不发起 IMAP 请求。 */
export function syncOverview(): SyncOverview {
  return {
    generatedAt: Date.now(),
    accounts: [...engines.values()].map((engine) => engine.snapshot())
  }
}

export function stopSync(): void {
  for (const engine of engines.values()) engine.stop()
  engines.clear()
}

/** 「选择文件夹」：连服务器刷新清单并返回全部文件夹（含未勾选的）。 */
export async function scanFolders(accountId: string): Promise<Folder[]> {
  const engine = engineFor(accountId)
  if (!engine) return listFolders(accountId)
  return engine.scanFolders()
}

export async function syncNow(accountId?: string): Promise<void> {
  const targets = accountId ? [accountId] : listAccounts().map((account) => account.id)
  for (const id of targets) {
    const engine = engineFor(id)
    if (!engine) continue
    if (engine.status().state === "disconnected") await engine.start()
    else await engine.syncNow()
  }
}

const downloads = new Map<string, DownloadTask>()
const MAX_FINISHED = 20
let downloadsEmitTimer: NodeJS.Timeout | null = null
let downloadsEmittedAt = 0

function emitDownloads(): void {
  if (downloadsEmitTimer) {
    clearTimeout(downloadsEmitTimer)
    downloadsEmitTimer = null
  }
  downloadsEmittedAt = Date.now()
  const tasks = listAttachmentDownloads()
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(CH.attachmentsDownloads, tasks)
  }
}

/** 进度每秒最多推 5 次，避免自动预取给浮层造成事件风暴。 */
function emitDownloadsThrottled(): void {
  const wait = 200 - (Date.now() - downloadsEmittedAt)
  if (wait <= 0) {
    emitDownloads()
    return
  }
  if (downloadsEmitTimer) return
  downloadsEmitTimer = setTimeout(() => {
    downloadsEmitTimer = null
    emitDownloads()
  }, wait)
  downloadsEmitTimer.unref?.()
}

/** 统一状态 → 下载管理器记录：自动预取只保留进行中，手动下载保留历史。 */
function recordTransferState(event: AttachmentStateEvent): void {
  const now = Date.now()
  if (event.status === "prefetching" || event.status === "downloading") {
    const previous = downloads.get(event.attachmentId)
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
      return
    }
    downloads.set(event.attachmentId, {
      attachmentId: event.attachmentId,
      messageId: event.messageId,
      filename: getAttachment(event.attachmentId)?.filename ?? "附件",
      status: event.status,
      source: event.source,
      loaded: 0,
      total: null,
      startedAt: now,
      finishedAt: null,
      path: null,
      error: undefined
    })
    return
  }
  // 自动预取的完成/失败不进「下载历史」，只用于把进行中条目移出浮层
  if (event.source === "prefetch") {
    downloads.delete(event.attachmentId)
    return
  }
  const task = downloads.get(event.attachmentId)
  if (!task) return
  task.finishedAt = now
  if (event.status === "cached") {
    task.status = "done"
    task.path = event.path ?? task.path
    task.error = undefined
  } else if (event.status === "error") {
    task.status = "error"
    task.error = event.error
  } else {
    task.status = "canceled"
  }
}

function recordTransferProgress(progress: AttachmentProgress): void {
  const task = downloads.get(progress.attachmentId)
  if (!task) return
  task.loaded = progress.loaded
  task.total = progress.total ?? task.total
  if (progress.source) task.source = progress.source
  emitDownloadsThrottled()
}

/** 下载中的排前面，其余只保留最近 20 条**手动**下载记录（自动预取不刷历史）。 */
export function listAttachmentDownloads(): DownloadTask[] {
  const all = [...downloads.values()]
  const active = all.filter((task) => task.status === "downloading" || task.status === "prefetching")
  const finished = all
    .filter((task) => task.status !== "downloading" && task.status !== "prefetching" && task.source === "manual")
    .sort((a, b) => (b.finishedAt ?? b.startedAt) - (a.finishedAt ?? a.startedAt))
    .slice(0, MAX_FINISHED)
  return [...active, ...finished]
}

/** 保存/打开成功后记下落盘路径，浮层里的「打开文件夹」用它。 */
export function recordDownloadPath(attachmentId: string, path: string): void {
  const task = downloads.get(attachmentId)
  if (!task) return
  task.path = path
  if (task.status === "downloading") {
    task.status = "done"
    task.finishedAt = Date.now()
  }
  emitDownloads()
}

/** 在资源管理器里定位文件；路径失效时返回 false。 */
export function revealAttachment(attachmentId: string): boolean {
  const path = downloads.get(attachmentId)?.path
  if (!path || !existsSync(path)) return false
  shell.showItemInFolder(path)
  return true
}

export function cancelAttachmentDownload(attachmentId: string): boolean {
  const task = downloads.get(attachmentId)
  if (!task || task.source !== "manual" || task.status !== "downloading") return false
  for (const engine of engines.values()) {
    if (engine.cancelDownload(attachmentId)) break
  }
  task.status = "canceled"
  task.finishedAt = Date.now()
  emitDownloads()
  return true
}

/** 清除下载记录：只删已结束的手动下载（完成/失败/取消），自动预取与正在下载的不动。 */
export function clearAttachmentDownloads(): number {
  let removed = 0
  for (const [id, task] of [...downloads]) {
    if (task.status === "downloading" || task.status === "prefetching") continue
    if (task.source !== "manual") continue
    downloads.delete(id)
    removed += 1
  }
  if (removed > 0) emitDownloads()
  return removed
}

/** 附件下载按邮件所属账户路由到对应引擎（多账户时不能下错账号）。 */
export async function downloadAttachment(
  messageId: string,
  attachmentId: string
): Promise<CachedAttachment | null> {
  const locator = getMessageLocator(messageId)
  const folder = getFolder(locator.folderId)
  if (!folder) return null
  const engine = engineFor(folder.accountId)
  if (!engine) return null
  const previous = downloads.get(attachmentId)
  const shared =
    previous?.status === "downloading" || previous?.status === "prefetching"
  // 自动预取正在进行时用户点保存/打开：共用同一个 job，不要把预取任务改写成手动任务
  // （否则浮层会出现「可取消」，取消会把用户正在等待的保存也一起杀掉）
  const task: DownloadTask = shared && previous
    ? previous
    : {
        attachmentId,
        messageId,
        filename: previous?.filename ?? getAttachment(attachmentId)?.filename ?? "附件",
        status: "downloading",
        source: "manual",
        loaded: 0,
        total: previous?.total ?? null,
        startedAt: Date.now(),
        finishedAt: null,
        path: null,
        error: undefined
      }
  if (!shared) {
    downloads.set(attachmentId, task)
    emitDownloads()
  }
  try {
    const result = await engine.downloadAttachment(messageId, attachmentId, (loaded, total) => {
      task.loaded = loaded
      task.total = total ?? task.total
      if (!shared) broadcastAttachmentProgress({ attachmentId, loaded, total, source: "manual" })
    })
    if (task.status === "canceled") return null
    task.status = result ? "done" : "error"
    task.finishedAt = Date.now()
    task.error = result ? undefined : "下载失败"
    if (result?.filename) task.filename = result.filename
    emitDownloads()
    return result
  } catch (error) {
    if (task.status !== "canceled") {
      task.status = "error"
      task.finishedAt = Date.now()
      task.error = error instanceof Error ? error.message : String(error)
      emitDownloads()
    }
    throw error
  }
}

/**
 * 附件管理页：分页查询 + 缓存文件校验。
 * `cached_at` 只是标记，LRU 或外部删除会让文件消失；发现文件不在就顺手清标记，页面显示未下载。
 */
export async function listAttachments(
  query: AttachmentListQuery
): Promise<{ items: AttachmentListItem[]; total: number }> {
  const page = queryAttachments(query)
  const items = await Promise.all(
    page.items.map(async (item) => {
      let cachedAt = item.cachedAt
      let localPath = item.localPath
      if (cachedAt !== null) {
        const path = attachmentCachePath(item.messageId, item.id, item.filename ?? "附件")
        if (!(await cachedFile(path))) {
          cachedAt = null
          clearAttachmentCached([item.id])
        }
      }
      if (localPath) {
        try {
          await access(localPath)
        } catch {
          // 用户自己删/移了另存的文件：本次当未下载，不改库（文件可能只是临时不可达）
          localPath = null
        }
      }
      return { ...item, cachedAt, localPath }
    })
  )
  return { items, total: page.total }
}

/** 附件管理页的「下载」：走下载管理器（进度、取消、去重都在那里）。 */
export async function cacheAttachment(
  messageId: string,
  attachmentId: string
): Promise<{ ok: boolean; path?: string; error?: string }> {
  try {
    const file = await downloadAttachment(messageId, attachmentId)
    if (!file) return { ok: false, error: "network: 拉取附件失败，请先同步这封邮件" }
    return { ok: true, path: file.path }
  } catch (error) {
    return { ok: false, error: String(error) }
  }
}

const PRECEDENCE: SyncState[] = ["error", "fetching", "selecting", "connecting", "idling", "disconnected"]
export function syncStatus(): SyncStatus {
  const all = [...engines.values()].map((engine) => engine.status())
  if (all.length === 0) return { state: "disconnected" }
  for (const state of PRECEDENCE) {
    const hit = all.find((item) => item.state === state)
    if (hit) return hit
  }
  return all[0]
}

function accountIdOfMessage(messageId: string): string | null {
  const locator = getMessageLocator(messageId)
  const folder = getFolder(locator.folderId)
  return folder ? folder.accountId : null
}


/** 把一批邮件按所属账户分组：多账户时各走各的引擎，不能混在一个连接里。 */
function groupByAccount(messageIds: string[]): Map<string, string[]> {
  const groups = new Map<string, string[]>()
  for (const id of messageIds) {
    let accountId: string | null = null
    try {
      accountId = accountIdOfMessage(id)
    } catch {
      accountId = null
    }
    if (!accountId) continue
    const list = groups.get(accountId)
    if (list) list.push(id)
    else groups.set(accountId, [id])
  }
  return groups
}

/** 已读态推送：失败不抛错，留在引擎队列里等下次对账前补发。 */
export function markReadRemote(ids: string[], read: boolean): void {
  for (const [accountId, group] of groupByAccount(ids)) {
    const engine = engines.get(accountId)
    if (!engine) continue
    void engine.markRead(group, read).catch((error) => {
      logger.error("[sync] push read state failed", accountId, String(error))
    })
  }
}

/** 本地发起的移动：目标文件夹决定账户，跨账户的邮件直接算失败。 */
export async function moveMessages(
  ids: string[],
  targetFolderId: string
): Promise<{ moved: number; failed: number }> {
  const target = getFolder(targetFolderId)
  if (!target) throw ipcError("not-found", "folder")
  const engine = engines.get(target.accountId)
  if (!engine) throw ipcError("network", "未连接")
  const idsInAccount = ids.filter((id) => {
    try {
      return accountIdOfMessage(id) === target.accountId
    } catch {
      return false
    }
  })
  const result = await engine.moveMessages(idsInAccount, targetFolderId)
  return { moved: result.moved, failed: result.failed + (ids.length - idsInAccount.length) }
}

/** 侧栏文件夹右键：全部标为已读（服务端一次性 STORE，本地一次性 SQL）。 */
export async function markFolderRead(folderId: string): Promise<{ updated: number }> {
  const folder = getFolder(folderId)
  if (!folder) throw ipcError("not-found", "folder")
  const engine = engines.get(folder.accountId)
  if (!engine) throw ipcError("network", "未连接")
  return engine.markFolderRead(folderId)
}

/** 侧栏文件夹右键：清空文件夹（服务器与本地，永久删除）。 */
export async function emptyFolder(folderId: string): Promise<{ deleted: number; failed: number }> {
  const folder = getFolder(folderId)
  if (!folder) throw ipcError("not-found", "folder")
  const engine = engines.get(folder.accountId)
  if (!engine) throw ipcError("network", "未连接")
  return engine.emptyFolder(folderId)
}

/** 本地发起的删除：默认进垃圾箱，离线/没有垃圾箱时由引擎按永久删除处理。 */
export async function deleteMessages(
  ids: string[],
  permanent: boolean
): Promise<{ deleted: number; failed: number }> {
  let deleted = 0
  let failed = 0
  for (const [accountId, group] of groupByAccount(ids)) {
    const engine = engines.get(accountId)
    if (!engine) {
      failed += group.length
      continue
    }
    try {
      const result = await engine.deleteMessages(group, permanent)
      deleted += result.deleted
      failed += result.failed
    } catch (error) {
      logger.error("[sync] delete failed", accountId, String(error))
      failed += group.length
    }
  }
  return { deleted, failed }
}
/** 正文懒加载入口：找不到引擎就当作没有正文，UI 显示占位。 */
export async function loadMessageBody(messageId: string): Promise<boolean> {
  try {
    const accountId = accountIdOfMessage(messageId)
    if (!accountId) return false
    const engine = engines.get(accountId)
    if (!engine) return false
    return await engine.fetchBody(messageId)
  } catch (error) {
    logger.error("[sync] load body failed", messageId, String(error))
    return false
  }
}
