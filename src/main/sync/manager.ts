import { logger } from "../log"
import { eventLoopStats } from "../metrics/event-loop"
import { BrowserWindow, shell } from "electron"
import { CH } from "@shared/channels"
import { ipcError } from "@shared/errors"
import { existsSync } from "node:fs"
import { access } from "node:fs/promises"
import type {
  ArchivePreview,
  ArchiveProgress,
  FolderEmptyProgress,
  ArchiveResult,
  ArchiveRule,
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
import { getAccount, listAccounts } from "../db/accounts"
import { ensureArchiveFolder, getFolder, listFolders, LOCAL_ACCOUNT_ID, updateFolderCounts } from "../db/folders"
import {
  countFolder,
  deleteMessages as deleteMessageRows,
  deleteMessagesInFolderChunk,
  duplicateMessage,
  getAttachment,
  getMessageAttachments,
  getMessageLocator,
  messageIdsInFolder,
  messageLocators,
  moveMessageRow,
  nextLocalUid,
  archivePreview as queryArchivePreview
} from "../db/messages"
import { getArchiveRule, saveArchiveRule } from "../db/archive"
import {
  clearAttachmentCached,
  clearAttachmentLocalPath,
  flaggedAttachmentRows,
  listAttachments as queryAttachments
} from "../db/attachments"
import { pruneCarry } from "../db/carry"
import { updateFirstSync } from "../db/first-sync"
import { attachmentCachePath, cachedFile, copyAttachmentCache, dropMessageCaches, type CachedAttachment } from "../attachments"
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
    emitAttachmentProgress: broadcastAttachmentProgress,
    emitArchiveProgress: broadcastArchiveProgress,
    emitEmptyProgress: broadcastFolderEmptyProgress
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

/** 清空文件夹的进度（邮箱管理对话框用）：只广播给窗口。 */
export function broadcastFolderEmptyProgress(progress: FolderEmptyProgress): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(CH.foldersEmptyProgress, progress)
  }
}

/** 立即归档的进度（归档对话框用）：只广播给窗口，不进同步事件时间线。 */
export function broadcastArchiveProgress(progress: ArchiveProgress): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(CH.archiveProgress, progress)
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
  // UIDVALIDITY 重建的 carry 是临时数据：长期没回溯到底的文件夹靠 30 天兜底清理
  try {
    pruneCarry()
  } catch (error) {
    logger.warn("[sync] prune carry failed", String(error))
  }
  for (const account of listAccounts()) void engineFor(account.id)?.start().catch(() => undefined)
}

export function startAccountSync(accountId: string): void {
  void engineFor(accountId)?.start().catch(() => undefined)
}

/** 「新邮件自动下载附件」开关或大小上限改了：清掉超限跳过标记并立即重试待预取队列（S4）。 */
export function notifyPrefetchSettingsChanged(): void {
  for (const engine of engines.values()) engine.prefetchSettingsChanged()
}

/** 手动批量下载 / 保存进行中：暂停所有账户启动新的自动预取。 */
export function pauseAutoPrefetchForBatch(): void {
  for (const engine of engines.values()) engine.pauseAutoPrefetch()
}

/** 批量任务结束（完成 / 取消 / 失败）后恢复自动预取队列。 */
export function resumeAutoPrefetchAfterBatch(): void {
  for (const engine of engines.values()) engine.resumeAutoPrefetch()
}

/** 删除本地副本后：让该附件不再被自动预取重新下载（持久化队列里打跳过标记）。 */
export function suppressPrefetchForAttachment(messageId: string, attachmentId: string): void {
  for (const engine of engines.values()) engine.suppressPrefetchAttachment(messageId, attachmentId)
}

export function stopAccountSync(accountId: string): void {
  const engine = engines.get(accountId)
  if (!engine) return
  engine.stop()
  engines.delete(accountId)
}

/** 删除账户前用：先移出引擎表，再等队列/回溯收尾，避免删库后还在写。 */
export async function stopAccountSyncAndWait(accountId: string): Promise<void> {
  const engine = engines.get(accountId)
  if (!engine) return
  engines.delete(accountId)
  await engine.stopAndDrain()
}

/** 「同步状态」面板：重连某个账户（error / disconnected 时用）。 */
export function reconnectAccount(accountId: string): boolean {
  stopAccountSync(accountId)
  startAccountSync(accountId)
  return true
}

/**
 * 暂停首次同步：停引擎、保留 first_sync 阶段与游标；引擎留在 engines 里是为了
 * 同步状态页仍能看到这个账户（状态 disconnected + 首次同步已暂停）。
 */
export async function pauseFirstSync(accountId: string): Promise<void> {
  const engine = engines.get(accountId) ?? engineFor(accountId)
  if (!engine) return
  await engine.pauseFirstSync()
}

/** 恢复首次同步：清 paused 后换一个新引擎，从暂停时的阶段续跑。 */
export function resumeFirstSync(accountId: string): void {
  updateFirstSync(accountId, { paused: false })
  const engine = engines.get(accountId)
  if (engine) {
    engine.stop()
    engines.delete(accountId)
  }
  startAccountSync(accountId)
}

/** 「同步状态」面板：全量只读快照。只读内存与本地库，不发起 IMAP 请求。 */
export function syncOverview(): SyncOverview {
  return {
    generatedAt: Date.now(),
    accounts: [...engines.values()].map((engine) => engine.snapshot()),
    eventLoop: eventLoopStats()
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

/** 统一状态 → 下载管理器记录：只保留进行中的任务（完成/失败即移除）。 */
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
  // 完成 / 失败 / 取消都不再保留历史：标题栏下载浮层下线后没有消费者，
  // 附件是否已缓存以库里的 cached_at 为准；留着只会让 downloads 在长会话里无限增长（2026-12-07）
  downloads.delete(event.attachmentId)
}

function recordTransferProgress(progress: AttachmentProgress): void {
  const task = downloads.get(progress.attachmentId)
  if (!task) return
  task.loaded = progress.loaded
  task.total = progress.total ?? task.total
  if (progress.source) task.source = progress.source
  emitDownloadsThrottled()
}

/** 下载中的任务（浮层下线后不再保留历史，只返回进行中的条目）。 */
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

export function cancelAttachmentDownload(
  attachmentId: string,
  options: { allowPrefetch?: boolean } = {}
): boolean {
  const task = downloads.get(attachmentId)
  if (!task) return false
  if (!options.allowPrefetch && (task.source !== "manual" || task.status !== "downloading")) return false
  let canceled = false
  for (const engine of engines.values()) {
    if (engine.cancelDownload(attachmentId)) {
      canceled = true
      break
    }
  }
  if (!canceled && !options.allowPrefetch) return false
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

async function mapLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let index = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const current = index
      index += 1
      if (current >= items.length) return
      await fn(items[current])
    }
  })
  await Promise.all(workers)
}

/**
 * 按状态筛选前先把带标记的行的文件校验一遍并清掉失效标记：
 * 否则 SQL 先按 cached_at/local_path 过滤、再校验文件，会出现「已下载筛选里显示未下载」和 total 偏大。
 * 游标按 id 递增，清理标记不会影响翻页；校验并发上限 20。
 */
async function reconcileAttachmentFlags(query: AttachmentListQuery): Promise<void> {
  let cursor = ""
  for (;;) {
    const rows = flaggedAttachmentRows(query, cursor, 200)
    if (rows.length === 0) return
    cursor = rows[rows.length - 1].id
    await mapLimit(rows, 20, async (row) => {
      if (row.cachedAt !== null) {
        const path = attachmentCachePath(row.messageId, row.id, row.filename ?? "附件")
        if (!(await cachedFile(path))) clearAttachmentCached([row.id])
      }
      if (row.localPath) {
        try {
          await access(row.localPath)
        } catch {
          // 状态筛选口径必须与展示一致：失效的另存路径清掉，下一次查询自然落到「未下载」
          clearAttachmentLocalPath([row.id])
        }
      }
    })
    if (rows.length < 200) return
  }
}

/**
 * 附件管理页：分页查询 + 缓存文件校验。
 * `cached_at` 只是标记，LRU 或外部删除会让文件消失；发现文件不在就顺手清标记，页面显示未下载。
 * `status = "downloading"` 时额外按下载管理器里进行中的附件 id 过滤（内存状态，不落库）。
 */
export async function listAttachments(
  query: AttachmentListQuery
): Promise<{ items: AttachmentListItem[]; total: number }> {
  if (query.status === "downloaded" || query.status === "missing") {
    try {
      await reconcileAttachmentFlags(query)
    } catch (error) {
      logger.warn("[attachments] reconcile flags failed", String(error))
    }
  }
  const activeIds =
    query.status === "downloading"
      ? listAttachmentDownloads()
          .filter((task) => task.status === "downloading" || task.status === "prefetching")
          .map((task) => task.attachmentId)
      : undefined
  const page = queryAttachments(query, activeIds)
  const items = page.items.map((item) => ({ ...item }))
  await mapLimit(items, 20, async (item) => {
    if (item.cachedAt !== null) {
      const path = attachmentCachePath(item.messageId, item.id, item.filename ?? "附件")
      if (!(await cachedFile(path))) {
        item.cachedAt = null
        clearAttachmentCached([item.id])
      }
    }
    if (item.localPath) {
      try {
        await access(item.localPath)
      } catch {
        // 用户自己删/移了另存的文件：本次当未下载，不改库（文件可能只是临时不可达）
        item.localPath = null
      }
    }
    // 未下载行若还在持久化预取队列里（等待重试 / 因超限跳过），把状态带给页面
    if (item.cachedAt === null && item.localPath === null) {
      const engine = engines.get(item.accountId)
      item.prefetchState = engine ? engine.prefetchStateOf(item.messageId) : null
    }
  })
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
export function syncStatus(accountId?: string): SyncStatus {
  // 界面按账户投影：指定账户时只回这一家的状态，避免多账户时进度串台
  if (accountId) {
    const engine = engines.get(accountId)
    return engine ? engine.status() : { state: "disconnected", accountId }
  }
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

  const rows = messageLocators(ids).flatMap((row) => {
    const folder = getFolder(row.folderId)
    return folder ? [{ row, folder }] : []
  })

  const localToLocal: typeof rows = []
  const localToServer: typeof rows = []
  const serverToLocal: typeof rows = []
  const serverToServer: typeof rows = []
  for (const item of rows) {
    if (item.folder.local && target.local) localToLocal.push(item)
    else if (item.folder.local) localToServer.push(item)
    else if (target.local) serverToLocal.push(item)
    else serverToServer.push(item)
  }

  let moved = 0
  let failed = ids.length - rows.length

  // 本地 → 本地：直接改行，合成负数 UID
  if (localToLocal.length > 0) {
    const touched = new Set<string>()
    for (const { row, folder } of localToLocal) {
      if (row.folderId === target.id) continue
      try {
        moveMessageRow(row.id, target.id, nextLocalUid(target.id))
        touched.add(folder.id)
        moved += 1
      } catch (error) {
        failed += 1
        logger.error("[sync] move local folder failed", row.id, String(error))
      }
    }
    touched.add(target.id)
    for (const folderId of touched) updateFolderCounts(folderId, countFolder(folderId))
    if (moved > 0) emitSync({ type: "messages", accountId: LOCAL_ACCOUNT_ID, folderId: "", added: 0 })
  }

  // 本地 → 服务器：按目标账户 APPEND
  if (localToServer.length > 0) {
    const engine = engines.get(target.accountId)
    if (!engine) {
      failed += localToServer.length
    } else {
      const result = await engine.moveToServerFolder(localToServer.map((item) => item.row.id), target.id)
      moved += result.moved
      failed += result.failed
    }
  }

  // 服务器 → 本地：按来源账户归档式移动（先缓存再删服务器副本）
  if (serverToLocal.length > 0) {
    const groups = new Map<string, string[]>()
    for (const { row, folder } of serverToLocal) {
      const list = groups.get(folder.accountId)
      if (list) list.push(row.id)
      else groups.set(folder.accountId, [row.id])
    }
    for (const [accountId, groupIds] of groups) {
      const engine = engines.get(accountId)
      if (!engine) {
        failed += groupIds.length
        continue
      }
      try {
        const result = await engine.moveToLocalFolder(groupIds, target.id)
        moved += result.moved
        failed += result.failed
      } catch (error) {
        failed += groupIds.length
        logger.error("[sync] move to local failed", accountId, String(error))
      }
    }
  }

  // 服务器 → 服务器：沿用原来的 MOVE（跨账户的不支持）
  if (serverToServer.length > 0) {
    const engine = engines.get(target.accountId)
    if (!engine) {
      failed += serverToServer.length
    } else {
      const sameAccount = serverToServer
        .filter((item) => item.folder.accountId === target.accountId)
        .map((item) => item.row.id)
      const skipped = serverToServer.length - sameAccount.length
      const result = await engine.moveMessages(sameAccount, target.id)
      moved += result.moved
      failed += result.failed + skipped
    }
  }

  return { moved, failed }
}

/** 侧栏文件夹右键：全部标为已读（服务端一次性 STORE，本地一次性 SQL）。 */
export async function markFolderRead(folderId: string): Promise<{ updated: number }> {
  const folder = getFolder(folderId)
  if (!folder) throw ipcError("not-found", "folder")
  const engine = engines.get(folder.accountId)
  if (!engine) throw ipcError("network", "未连接")
  return engine.markFolderRead(folderId)
}

/** 侧栏文件夹右键：清空文件夹——把邮件全部移到「已删除」（可恢复），不永久删除。
 *  本地文件夹同样适用：移到 MailDesk 本地「已删除」（SQL 改行，不联网）。 */
export async function trashAllFolder(folderId: string): Promise<{ moved: number; failed: number }> {
  const folder = getFolder(folderId)
  if (!folder) throw ipcError("not-found", "folder")
  const trash = listFolders(folder.accountId).find((item) => item.role === "trash")
  if (!trash || trash.id === folder.id) {
    throw ipcError("unsupported", "这个账户没有可用的「已删除」文件夹")
  }
  const ids = messageIdsInFolder(folder.id)
  if (ids.length === 0) return { moved: 0, failed: 0 }
  return moveMessages(ids, trash.id)
}

/** 清空文件夹（服务器与本地永久删除）；邮箱管理页的「删除全部」仍用这个语义 */
export async function emptyFolder(folderId: string): Promise<{ deleted: number; failed: number }> {
  const folder = getFolder(folderId)
  if (!folder) throw ipcError("not-found", "folder")
  const engine = engines.get(folder.accountId)
  if (!engine) throw ipcError("network", "未连接")
  return engine.emptyFolder(folderId)
}

/** MailDesk 本地文件夹：永久清空只动本地库（行 + 附件缓存），分批让出事件循环。 */
export async function emptyLocalFolder(folderId: string): Promise<{ deleted: number; failed: number }> {
  const folder = getFolder(folderId)
  if (!folder || !folder.local) throw ipcError("not-found", "folder")
  const ids = messageIdsInFolder(folderId)
  dropMessageCaches(ids)
  let deleted = 0
  broadcastFolderEmptyProgress({
    folderId,
    phase: "local",
    done: 0,
    total: ids.length,
    deleted: 0,
    failed: 0
  })
  for (;;) {
    const rows = deleteMessagesInFolderChunk(folderId)
    if (rows === 0) break
    deleted += rows
    broadcastFolderEmptyProgress({
      folderId,
      phase: "local",
      done: deleted,
      total: ids.length,
      deleted,
      failed: 0
    })
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  updateFolderCounts(folderId, countFolder(folderId))
  // 附件管理页依赖 sync 事件刷新；本地清空不会走引擎，需要显式广播
  emitSync({ type: "messages", accountId: LOCAL_ACCOUNT_ID, folderId: "", added: 0 })
  return { deleted, failed: 0 }
}

/** 自动存档（本地归档）规则：读 / 存 / 预览 / 立即执行。 */
export function archiveRule(accountId: string): ArchiveRule {
  return getArchiveRule(accountId)
}

export function saveArchiveRuleForAccount(accountId: string, patch: Partial<ArchiveRule>): ArchiveRule {
  const rule = saveArchiveRule(accountId, patch)
  if (rule.enabled) {
    const account = getAccount(accountId)
    if (account) {
      ensureArchiveFolder(account)
      // 侧栏 MailDesk 分组刷新：新账户归档文件夹需要立刻出现
      emitSync({ type: "messages", accountId: LOCAL_ACCOUNT_ID, folderId: "", added: 0 })
    }
  }
  return rule
}

export function archivePreviewForAccount(
  accountId: string,
  rule: { months: number; scope: "inbox" | "all" }
): ArchivePreview {
  return queryArchivePreview(accountId, rule.months, rule.scope)
}

/** 归档安全点停止（当前一封结束就收尾）。 */
export function stopArchiveNow(accountId: string): boolean {
  return engines.get(accountId)?.stopArchiveNow() ?? false
}

/** 清空文件夹安全点停止（当前一批结束就收尾）。 */
export function stopEmptyFolder(folderId: string): boolean {
  const folder = getFolder(folderId)
  if (!folder) return false
  return engines.get(folder.accountId)?.stopEmptyNow(folderId) ?? false
}

/** 手动「立即归档」：引擎负责排队、缓存正文与附件、删服务器副本 */
export async function runArchiveNow(accountId: string): Promise<ArchiveResult> {
  const engine = engines.get(accountId)
  if (!engine) throw ipcError("network", "账户未连接")
  const outcome = await engine.archiveNow()
  return {
    at: outcome.at,
    archived: outcome.archived,
    skipped: outcome.skipped,
    failed: outcome.failed,
    stopped: outcome.halted
  }
}

/** 复制邮件的目标文件夹决定账户；跨账户的服务器→服务器复制不支持。 */
export async function copyMessages(
  ids: string[],
  targetFolderId: string
): Promise<{ copied: number; failed: number }> {
  const target = getFolder(targetFolderId)
  if (!target) throw ipcError("not-found", "folder")

  const rows = messageLocators(ids).flatMap((row) => {
    const folder = getFolder(row.folderId)
    return folder ? [{ row, folder }] : []
  })
  const localToLocal: typeof rows = []
  const localToServer: typeof rows = []
  const serverToLocal: typeof rows = []
  const serverToServer: typeof rows = []
  for (const item of rows) {
    if (item.folder.local && target.local) localToLocal.push(item)
    else if (item.folder.local) localToServer.push(item)
    else if (target.local) serverToLocal.push(item)
    else serverToServer.push(item)
  }

  let copied = 0
  let failed = ids.length - rows.length

  // 本地 → 本地：复制行 + 复制附件缓存
  if (localToLocal.length > 0) {
    const touched = new Set<string>([target.id])
    for (const { row, folder } of localToLocal) {
      if (row.folderId === target.id) continue
      touched.add(folder.id)
      try {
        const attachments = getMessageAttachments(row.id)
        let missing = false
        for (const item of attachments) {
          if (item.cachedAt) continue
          const path = attachmentCachePath(row.id, item.id, item.filename ?? "附件")
          if (!(await cachedFile(path))) {
            missing = true
            break
          }
        }
        if (missing) throw new Error("附件缓存不完整")
        const duplicated = duplicateMessage(row.id, target.id, nextLocalUid(target.id), row.archivedAt ?? Date.now())
        for (const item of duplicated.attachments) {
          await copyAttachmentCache(row.id, item.fromId, item.filename, duplicated.id, item.toId)
        }
        copied += 1
      } catch (error) {
        failed += 1
        logger.error("[sync] copy local failed", row.id, String(error))
      }
    }
    for (const folderId of touched) updateFolderCounts(folderId, countFolder(folderId))
    if (copied > 0) emitSync({ type: "messages", accountId: LOCAL_ACCOUNT_ID, folderId: "", added: 0 })
  }

  // 本地 → 服务器：APPEND，并在本地保留一份镜像
  if (localToServer.length > 0) {
    const engine = engines.get(target.accountId)
    if (!engine) {
      failed += localToServer.length
    } else {
      const result = await engine.copyToServerFolder(localToServer.map((item) => item.row.id), target.id)
      copied += result.copied
      failed += result.failed
    }
  }

  // 服务器 → 本地：复制一份本地邮件（服务器源不动）
  if (serverToLocal.length > 0) {
    const groups = new Map<string, string[]>()
    for (const { row, folder } of serverToLocal) {
      const list = groups.get(folder.accountId)
      if (list) list.push(row.id)
      else groups.set(folder.accountId, [row.id])
    }
    for (const [accountId, groupIds] of groups) {
      const engine = engines.get(accountId)
      if (!engine) {
        failed += groupIds.length
        continue
      }
      try {
        const result = await engine.copyToLocalFolder(groupIds, target.id)
        copied += result.copied
        failed += result.failed
      } catch (error) {
        failed += groupIds.length
        logger.error("[sync] copy to local failed", accountId, String(error))
      }
    }
  }

  // 服务器 → 服务器：IMAP COPY（仅同账户）
  if (serverToServer.length > 0) {
    const engine = engines.get(target.accountId)
    if (!engine) {
      failed += serverToServer.length
    } else {
      const sameAccount = serverToServer
        .filter((item) => item.folder.accountId === target.accountId)
        .map((item) => item.row.id)
      failed += serverToServer.length - sameAccount.length
      const result = await engine.copyServerToServer(sameAccount, target.id)
      copied += result.copied
      failed += result.failed
    }
  }

  return { copied, failed }
}

/** 本地发起的删除：默认进垃圾箱，离线/没有垃圾箱时由引擎按永久删除处理。 */
export async function deleteMessages(
  ids: string[],
  permanent: boolean
): Promise<{ deleted: number; failed: number }> {
  let deleted = 0
  let failed = 0
  let localDeleted = false
  for (const [accountId, group] of groupByAccount(ids)) {
    // MailDesk 本地账户没有引擎：归档邮件只存在本地。
    // 非永久删除先进本地「已删除」（回收站，可复原），永久删除才真正删库 + 清附件缓存。
    if (accountId === LOCAL_ACCOUNT_ID) {
      const trash = permanent ? null : listFolders(LOCAL_ACCOUNT_ID).find((item) => item.role === "trash")
      if (trash) {
        const locators = messageLocators(group)
        const already = locators.filter((item) => item.folderId === trash.id).map((item) => item.id)
        const rest = locators.filter((item) => item.folderId !== trash.id).map((item) => item.id)
        if (rest.length > 0) {
          const moved = await moveMessages(rest, trash.id)
          deleted += moved.moved
          failed += moved.failed
        }
        if (already.length > 0) {
          dropMessageCaches(already)
          deleteMessageRows(already)
          deleted += already.length
          localDeleted = true
        }
        continue
      }
      dropMessageCaches(group)
      deleteMessageRows(group)
      deleted += group.length
      localDeleted = true
      continue
    }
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
  // 本地邮件删除/清空不会走引擎 afterLocalChange，附件页需要显式刷新事件
  if (localDeleted) emitSync({ type: "messages", accountId: LOCAL_ACCOUNT_ID, folderId: "", added: 0 })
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
