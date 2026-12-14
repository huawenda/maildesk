import { app } from "electron"
import { createWriteStream } from "node:fs"
import { mkdir, copyFile, readdir, rename, rm, stat, utimes } from "node:fs/promises"
import { dirname, join } from "node:path"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import {
  attachmentsWithoutCacheFlag,
  isAttachmentCacheBackfilled,
  markAttachmentCacheBackfilled,
  setAttachmentCached
} from "./db/attachments"
import { archivedMessageIdSet } from "./db/messages"

/**
 * 附件本地缓存（对齐 Foxmail 的做法：后台先落盘，点保存只是拷文件）。
 *
 * 目录：`<userData>/attachments/<messageId>/<attachmentId>/<原文件名>`
 * - 每封邮件一个目录、每个附件一个子目录：原文件名可以原样保留（`shell.openPath` 打开时
 *   标题栏里就是真实文件名），同名的两个附件也不会互相覆盖。
 * - 上限 `CACHE_LIMIT`，超出按「最久未使用」（mtime）删，避免营销邮件的大附件吃满磁盘。
 */
export const CACHE_LIMIT = 1024 * 1024 * 1024

export interface CachedAttachment {
  filename: string
  mime: string | null
  /** 本地缓存文件的绝对路径 */
  path: string
}

const cacheRoot = (): string => join(app.getPath("userData"), "attachments")

/** 文件名里不能出现路径分隔符与 Windows 保留字符，否则写盘会失败。 */
export function safeFilename(name: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").trim()
  return cleaned.length > 0 ? cleaned.slice(0, 180) : "附件"
}

export function attachmentCachePath(messageId: string, attachmentId: string, filename: string): string {
  return join(cacheRoot(), messageId, attachmentId, safeFilename(filename))
}

/** 缓存文件是否可用（存在且非空；中断留下的半截文件不算）。 */
export async function cachedFile(path: string): Promise<boolean> {
  try {
    const info = await stat(path)
    return info.isFile() && info.size > 0
  } catch {
    return false
  }
}

/** 命中缓存时摸一下 mtime，LRU 清理才不会把常用的附件删掉。 */
export async function touchCacheFile(path: string): Promise<void> {
  const now = new Date()
  await utimes(path, now, now).catch(() => undefined)
}

/** 复制邮件时复用已有缓存：把源邮件的附件缓存拷到新邮件的缓存目录并写 cached_at */
export async function copyAttachmentCache(
  fromMessageId: string,
  fromAttachmentId: string,
  filename: string | null,
  toMessageId: string,
  toAttachmentId: string
): Promise<boolean> {
  const from = attachmentCachePath(fromMessageId, fromAttachmentId, filename ?? "附件")
  if (!(await cachedFile(from))) return false
  const to = attachmentCachePath(toMessageId, toAttachmentId, filename ?? "附件")
  await mkdir(dirname(to), { recursive: true })
  await copyFile(from, to)
  setAttachmentCached(toAttachmentId, Date.now())
  return true
}

/**
 * 把 IMAP 下载流直接写进目标文件（先写 `.part` 再改名）：
 * 40MB 的附件不再整包进内存，中断也不会留下一个能被误当成缓存的半截文件。
 */
export async function streamToFile(
  source: Readable,
  target: string,
  onBytes?: (loaded: number) => void
): Promise<number> {
  await mkdir(dirname(target), { recursive: true })
  const partial = `${target}.part`
  let loaded = 0
  try {
    await pipeline(
      source,
      async function* (chunks: AsyncIterable<Buffer>) {
        for await (const chunk of chunks) {
          loaded += chunk.length
          onBytes?.(loaded)
          yield chunk
        }
      },
      createWriteStream(partial)
    )
    await rename(partial, target)
    return loaded
  } catch (error) {
    await rm(partial, { force: true }).catch(() => undefined)
    throw error
  }
}

/** 删掉一封邮件的全部附件缓存（删邮件 / 删文件夹 / 换 UID 重拉时调用）。 */
export async function dropMessageCache(messageId: string): Promise<void> {
  if (!messageId) return
  await rm(join(cacheRoot(), messageId), { recursive: true, force: true }).catch(() => undefined)
}

/** 删掉单个附件的缓存目录（附件管理页「删除本地副本」）：不碰用户另存的副本。 */
export async function removeAttachmentCache(messageId: string, attachmentId: string): Promise<void> {
  if (!messageId || !attachmentId) return
  await rm(join(cacheRoot(), messageId, attachmentId), { recursive: true, force: true }).catch(
    () => undefined
  )
}

/** 批量版本：调用方在删库前拿到 id 列表，删库后 fire-and-forget 清缓存。
 *  一次 readdir 求交集，再删命中的目录：删除整账户时可能是几万个 id，
 *  逐个 rm 会让主进程派生几万个 fs 操作（2026-12-14）。 */
export function dropMessageCaches(messageIds: Iterable<string>): void {
  const wanted = new Set(messageIds)
  if (wanted.size === 0) return
  void (async () => {
    let dirs: string[]
    try {
      dirs = await readdir(cacheRoot())
    } catch {
      return
    }
    await Promise.all(
      dirs
        .filter((dir) => wanted.has(dir))
        .map((dir) => rm(join(cacheRoot(), dir), { recursive: true, force: true }).catch(() => undefined))
    )
  })()
}

interface CacheEntry {
  path: string
  size: number
  mtime: number
  messageId: string
  attachmentId: string
}

async function collectEntries(): Promise<CacheEntry[]> {
  const entries: CacheEntry[] = []
  let messages: string[]
  try {
    messages = await readdir(cacheRoot())
  } catch {
    return entries
  }
  for (const messageId of messages) {
    let attachments: string[]
    try {
      attachments = await readdir(join(cacheRoot(), messageId))
    } catch {
      continue
    }
    for (const attachmentId of attachments) {
      const dir = join(cacheRoot(), messageId, attachmentId)
      let files: string[]
      try {
        files = await readdir(dir)
      } catch {
        continue
      }
      for (const name of files) {
        const path = join(dir, name)
        try {
          const info = await stat(path)
          if (info.isFile()) {
            entries.push({ path, size: info.size, mtime: info.mtimeMs, messageId, attachmentId })
          }
        } catch {
          // 并发删除时会拿不到，忽略
        }
      }
    }
  }
  return entries
}

/**
 * 超上限就按 mtime 从旧到新删；启动后与每次下载完成后各跑一次（成本是几次 readdir）。
 * 返回被删掉的文件所属的附件 id，调用方据此清 `attachment.cached_at`（LRU 删了文件但库里还标着已下载）。
 */
export async function pruneAttachmentCache(
  limit = CACHE_LIMIT
): Promise<{ messageId: string; attachmentId: string }[]> {
  const entries = await collectEntries()
  // 已归档邮件的附件是唯一副本（服务器上已经删了）：不参与 LRU，也不计入上限
  let archived = new Set<string>()
  try {
    archived = archivedMessageIdSet([...new Set(entries.map((entry) => entry.messageId))])
  } catch {
    // 库还没打开（极端启动顺序）：这一轮不保护，下一轮再按库里的标记来
  }
  const live = archived.size > 0 ? entries.filter((entry) => !archived.has(entry.messageId)) : entries
  let total = live.reduce((sum, entry) => sum + entry.size, 0)
  if (total <= limit) return []
  live.sort((a, b) => a.mtime - b.mtime)
  const removed = new Map<string, { messageId: string; attachmentId: string }>()
  for (const entry of live) {
    if (total <= limit) break
    await rm(entry.path, { force: true }).catch(() => undefined)
    total -= entry.size
    removed.set(entry.attachmentId, {
      messageId: entry.messageId,
      attachmentId: entry.attachmentId
    })
  }
  return [...removed.values()]
}

/**
 * 迁移 v11 之前缓存的附件没有 `cached_at`：启动时补扫一次，否则老缓存会全部显示「未下载」。
 * 用 `setting.attachmentCacheV1` 标记只跑一次；文件不在的不改动（本来就该是未下载）。
 */
export async function backfillCacheFlags(): Promise<number> {
  if (isAttachmentCacheBackfilled()) return 0
  const rows = attachmentsWithoutCacheFlag()
  let repaired = 0
  for (const row of rows) {
    const path = attachmentCachePath(row.message_id, row.id, row.filename ?? "附件")
    if (await cachedFile(path)) {
      setAttachmentCached(row.id, Date.now())
      repaired += 1
    }
  }
  markAttachmentCacheBackfilled()
  return repaired
}
