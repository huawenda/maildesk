/**
 * 附件服务：按需下载、下载任务表查询/取消、附件管理页分页查询与缓存标记对账。
 * 只依赖引擎注册表、下载任务表与 db；窗口广播通过 `broadcast.ts`。
 */
import { access } from "node:fs/promises"
import type {
  AttachmentListItem,
  AttachmentListQuery,
  DownloadTask
} from "@shared/types"
import { logger } from "../log"
import { getFolder } from "../db/folders"
import { getMessageLocator } from "../db/message-body"
import {
  clearAttachmentCached,
  clearAttachmentLocalPath,
  flaggedAttachmentRows,
  listAttachments as queryAttachments
} from "../db/attachments"
import { attachmentCachePath, cachedFile, type CachedAttachment } from "../attachments"
import { cancelDownloadOnEngines, engineFor, getEngine } from "./engine-registry"
import { broadcastAttachmentProgress } from "./broadcast"
import { downloadTracker } from "./download-tracker"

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
  const { task, shared } = downloadTracker.beginManual(messageId, attachmentId)
  try {
    const result = await engine.downloadAttachment(messageId, attachmentId, (loaded, total) => {
      task.loaded = loaded
      task.total = total ?? task.total
      if (!shared) broadcastAttachmentProgress({ attachmentId, loaded, total, source: "manual" })
    })
    if (task.status === "canceled") return null
    if (result?.filename) task.filename = result.filename
    downloadTracker.finish(attachmentId, result ? "done" : "error", result ? undefined : "下载失败")
    return result
  } catch (error) {
    if (task.status !== "canceled") {
      downloadTracker.finish(
        attachmentId,
        "error",
        error instanceof Error ? error.message : String(error)
      )
    }
    throw error
  }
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

/** 下载中的任务（浮层下线后不再保留历史，只返回进行中的条目）。 */
export function listAttachmentDownloads(): DownloadTask[] {
  return downloadTracker.list()
}

/** 批量下载排队：把待处理附件标为 queued，让它们进入「下载中」集合。 */
export function queueAttachmentDownloads(
  items: { attachmentId: string; messageId: string }[]
): void {
  downloadTracker.enqueue(items)
}

export function dequeueAttachmentDownload(attachmentId: string): void {
  downloadTracker.dequeue(attachmentId)
}

/** 保存/打开成功后记下落盘路径，浮层里的「打开文件夹」用它。 */
export function recordDownloadPath(attachmentId: string, path: string): void {
  downloadTracker.recordPath(attachmentId, path)
}

export function cancelAttachmentDownload(
  attachmentId: string,
  options: { allowPrefetch?: boolean } = {}
): boolean {
  const task = downloadTracker.get(attachmentId)
  if (!task) return false
  if (!options.allowPrefetch && (task.source !== "manual" || task.status !== "downloading")) return false
  const canceled = cancelDownloadOnEngines(attachmentId)
  if (!canceled && !options.allowPrefetch) return false
  downloadTracker.markCanceled(attachmentId)
  return true
}

/** 清除下载记录：只删已结束的手动下载（完成/失败/取消），自动预取与正在下载的不动。 */
export function clearAttachmentDownloads(): number {
  return downloadTracker.clearFinishedManual()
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
  const activeIds = query.status === "downloading" ? downloadTracker.activeIds() : undefined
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
      const engine = getEngine(item.accountId)
      item.prefetchState = engine ? engine.prefetchStateOf(item.messageId) : null
    }
  })
  return { items, total: page.total }
}
