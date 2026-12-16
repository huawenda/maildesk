/**
 * 待推送已读/未读标志：内存表 + 推送服务器 + 按文件夹清理。
 * 落库由 db/sync-state 负责；本模块只操作传入的内存 Map 与数据库调用。
 */
import type { ImapFlow } from "imapflow"
import { logger } from "../log"
import { getFolder } from "../db/folders"
import { deletePendingFlag, deletePendingFlags, deletePendingFlagsForFolder } from "../db/sync-state"

export interface FlushFlagsOptions {
  client(): ImapFlow | null
  stopped(): boolean
  withoutServerEvents<T>(fn: () => Promise<T>): Promise<T>
}

/** 内存与持久化队列里同时丢弃指定文件夹（或部分 UID）的待推送已读。 */
export function forgetPendingFlags(pending: Map<string, boolean>, folderId: string, uids?: number[]): void {
  if (uids && uids.length > 0) {
    const wanted = new Set(uids)
    for (const key of [...pending.keys()]) {
      const separator = key.lastIndexOf(":")
      if (key.slice(0, separator) !== folderId) continue
      if (wanted.has(Number(key.slice(separator + 1)))) pending.delete(key)
    }
    deletePendingFlags(folderId, uids)
    return
  }
  const prefix = folderId + ":"
  for (const key of [...pending.keys()]) {
    if (key.startsWith(prefix)) pending.delete(key)
  }
  deletePendingFlagsForFolder(folderId)
}

/** 把待推送的已读态发给服务器。必须在拿锁之前调用，内部自己加锁。 */
export async function flushPendingFlags(
  pending: Map<string, boolean>,
  opts: FlushFlagsOptions
): Promise<void> {
  if (pending.size === 0) return
  const client = opts.client()
  if (!client) return
  const groups = new Map<string, { folder: ReturnType<typeof getFolder> & object; read: number[]; unread: number[] }>()
  for (const [key, read] of pending) {
    const separator = key.lastIndexOf(":")
    const folderId = key.slice(0, separator)
    const uid = Number(key.slice(separator + 1))
    const folder = getFolder(folderId)
    if (!folder || !Number.isFinite(uid)) {
      pending.delete(key)
      // 文件夹已删 / 脏 key：持久化队列里的残行一并清掉，避免每次启动都重试
      if (Number.isFinite(uid)) deletePendingFlag(folderId, uid)
      continue
    }
    let group = groups.get(folderId)
    if (!group) {
      group = { folder, read: [], unread: [] }
      groups.set(folderId, group)
    }
    if (read) group.read.push(uid)
    else group.unread.push(uid)
  }
  for (const [folderId, group] of groups) {
    if (opts.stopped() || !opts.client()) return
    try {
      const lock = await client.getMailboxLock(group.folder.path)
      try {
        if (group.read.length > 0) {
          await opts.withoutServerEvents(() =>
            client.messageFlagsAdd(group.read.join(","), ["\\Seen"], { uid: true })
          )
          for (const uid of group.read) pending.delete(folderId + ":" + String(uid))
          deletePendingFlags(folderId, group.read)
        }
        if (group.unread.length > 0) {
          await opts.withoutServerEvents(() =>
            client.messageFlagsRemove(group.unread.join(","), ["\\Seen"], { uid: true })
          )
          for (const uid of group.unread) pending.delete(folderId + ":" + String(uid))
          deletePendingFlags(folderId, group.unread)
        }
      } finally {
        lock.release()
      }
    } catch (error) {
      logger.error("[sync] push flags failed", group.folder.path, String(error))
    }
  }
}
