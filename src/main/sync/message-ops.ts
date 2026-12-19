/**
 * 引擎里与「邮件/文件夹写操作」相关的实现：删除服务器副本、移动 / 复制（本地↔服务器）、
 * 删除（进垃圾箱 / 永久删除）。连接、串行队列与状态机由 SyncEngine 通过 `MessageOpsContext` 注入。
 */
import { readFile } from "node:fs/promises"
import type { ImapFlow } from "imapflow"
import { ipcError } from "@shared/errors"
import type { Account, Folder } from "@shared/types"
import { logger } from "../log"
import { getFolder, listFolders, updateFolderCounts } from "../db/folders"
import {
  archiveIntoLocalFolder,
  countFolder,
  deleteMessages as deleteMessageRows,
  duplicateMessage,
  getMessage,
  getMessageAttachments,
  messageLocators,
  moveMessageRow,
  moveMessageToServerRow,
  nextLocalUid
} from "../db/messages"
import { getMessageLocator } from "../db/message-body"
import { upsertPendingMove } from "../db/pending"
import {
  attachmentCachePath,
  cachedFile,
  copyAttachmentCache,
  dropMessageCaches,
  type CachedAttachment
} from "../attachments"
import { buildEml, type EmlAttachment } from "./eml"

export interface MessageOpsContext {
  account: Account
  stopped(): boolean
  ensureConnected(): Promise<void>
  client(): ImapFlow | null
  fetchBodyNow(messageId: string): Promise<boolean>
  downloadAttachment(messageId: string, attachmentId: string): Promise<CachedAttachment | null>
  withoutServerEvents<T>(fn: () => Promise<T>): Promise<T>
  forgetPendingFlag(folderId: string, uid: number): void
  forgetPendingFlags(folderId: string, uids?: number[]): void
  afterLocalChange(folderIds: string[]): void
  emitMessageChange(): void
  openInboxForIdle(): Promise<void>
}

/** 本地缓存重建 MIME 并 APPEND 到服务器；返回 APPENDUID（服务器不支持时为 null） */
export async function appendMessage(id: string, target: Folder, client: ImapFlow): Promise<number | null> {
  const detail = getMessage(id)
  const attachments: EmlAttachment[] = []
  for (const attachment of detail.attachments) {
    const path = attachmentCachePath(id, attachment.id, attachment.filename ?? "附件")
    if (!(await cachedFile(path))) throw new Error("附件缓存已丢失")
    attachments.push({
      filename: attachment.filename,
      mime: attachment.mime,
      data: await readFile(path)
    })
  }
  const raw = buildEml({
    fromName: detail.fromName,
    fromAddr: detail.fromAddr,
    to: detail.to,
    cc: detail.cc,
    subject: detail.subject,
    sentAt: detail.sentAt,
    messageId: detail.messageId,
    bodyHtml: detail.bodyHtml,
    bodyText: detail.bodyText,
    attachments
  })
  const flags: string[] = []
  if (detail.isRead) flags.push("\\Seen")
  if (detail.isFlagged) flags.push("\\Flagged")
  const response = await client.append(
    target.path,
    raw,
    flags,
    detail.sentAt ? new Date(detail.sentAt) : undefined
  )
  if (!response) throw new Error("服务器拒绝 APPEND")
  return typeof response.uid === "number" ? response.uid : null
}

/** 归档时删除服务器副本：只有本地正文与附件都确认齐全后才会调到这里。 */
export async function deleteServerCopy(ctx: MessageOpsContext, folder: Folder, uid: number): Promise<void> {
  const client = ctx.client()
  if (!client) throw ipcError("network", "未连接")
  const lock = await client.getMailboxLock(folder.path)
  try {
    // 没有 UIDPLUS 时，imapflow 退化成普通 EXPUNGE：会清掉本箱所有 \Deleted。
    // 先只读检查有没有「别人挂着的待删除」；有就跳过这一封，绝不为归档误删别的邮件。
    if (!client.capabilities.has("UIDPLUS")) {
      const pending = await client.search({ deleted: true }, { uid: true })
      if (pending === false || pending === undefined) {
        throw new Error("无法确认服务器上的待删除邮件，跳过本次删除")
      }
      const others = pending.map(Number).filter((item) => item !== uid)
      if (others.length > 0) {
        throw new Error(
          `服务器上还有 ${others.length} 封其它待删除邮件，跳过本次删除以免误删（下一轮重试）`
        )
      }
    }
    // 这里是本地发起的删除：EXPUNGE 事件由本地逻辑收尾，不要在事件里再删一次
    const ok = await ctx.withoutServerEvents(() => client.messageDelete(String(uid), { uid: true }))
    if (ok) return
    // imapflow 删除失败返回 false（不抛异常）。先确认是不是「服务器上已经没有了」：
    // 确实不存在才算成功，否则必须让这封跳过，绝不能把服务器上还在的邮件标成已归档。
    const stillThere = await client.fetchOne(String(uid), { flags: true }, { uid: true })
    if (!stillThere) return
    throw new Error("服务器拒绝删除（STORE \\Deleted / EXPUNGE 失败）")
  } finally {
    lock.release()
  }
}

/**
 * 服务器邮件 → MailDesk 本地文件夹：和自动归档同一套安全顺序
 * （正文 + 全部附件先落本地，再删服务器副本，最后改 folder_id）。
 */
export async function moveToLocalFolder(
  ctx: MessageOpsContext,
  ids: string[],
  targetFolderId: string
): Promise<{ moved: number; failed: number }> {
  await ctx.ensureConnected()
  let moved = 0
  let failed = 0
  const sourceFolders = new Set<string>()
  for (const id of ids) {
    if (ctx.stopped()) break
    let locator: ReturnType<typeof getMessageLocator>
    try {
      locator = getMessageLocator(id)
    } catch {
      failed += 1
      continue
    }
    const folder = getFolder(locator.folderId)
    if (!folder || folder.local) {
      failed += 1
      continue
    }
    // pending_move 的服务器副本在目标箱，这里拿不到它的真实 UID；先拒绝，
    // 等对账认领后再移动，避免把负数 UID 发给服务器
    if (locator.uid < 1) {
      failed += 1
      continue
    }
    sourceFolders.add(folder.id)
    try {
      if (!(await ctx.fetchBodyNow(id))) throw new Error("正文未取全")
      for (const attachment of getMessageAttachments(id)) {
        // 统一经下载器校验文件（cachedAt 可能过期），缺了就补下
        const cached = await ctx.downloadAttachment(id, attachment.id)
        if (!cached) throw new Error("附件未取全")
      }
      await deleteServerCopy(ctx, folder, locator.uid)
      archiveIntoLocalFolder(id, targetFolderId, Date.now())
      // 搬走后源 UID 的待推送已读状态不再有意义
      ctx.forgetPendingFlag(folder.id, locator.uid)
      moved += 1
    } catch (error) {
      failed += 1
      logger.error("[sync] move to local failed", ctx.account.email, folder.path, locator.uid, String(error))
    }
  }
  for (const folderId of [...sourceFolders, targetFolderId]) {
    updateFolderCounts(folderId, countFolder(folderId))
  }
  ctx.emitMessageChange()
  // 逐封 SELECT 过源文件夹：结束后切回 INBOX，IDLE 才能继续盯收件箱
  await ctx.openInboxForIdle()
  return { moved, failed }
}

/**
 * MailDesk 本地邮件 → 服务器文件夹：本地缓存重建成 MIME 后 APPEND。
 * 附件缓存不全时整封失败，不删本地行（避免两头都没有）。
 */
export async function moveToServerFolder(
  ctx: MessageOpsContext,
  ids: string[],
  targetFolderId: string
): Promise<{ moved: number; failed: number }> {
  const target = getFolder(targetFolderId)
  if (!target || target.local) throw ipcError("not-found", "folder")
  await ctx.ensureConnected()
  const client = ctx.client()
  if (!client) throw ipcError("network", "未连接")
  let moved = 0
  let failed = 0
  const sourceFolders = new Set<string>()
  for (const id of ids) {
    if (ctx.stopped()) break
    try {
      const detail = getMessage(id)
      sourceFolders.add(detail.folderId)
      const uid = await appendMessage(id, target, client)
      if (typeof uid === "number") {
        moveMessageToServerRow(id, target.id, uid)
      } else {
        // 没有 APPENDUID：本地行交给目标文件夹下一次对账重新拉回
        dropMessageCaches([id])
        deleteMessageRows([id])
      }
      moved += 1
    } catch (error) {
      failed += 1
      logger.error("[sync] append to server failed", ctx.account.email, target.path, id, String(error))
    }
  }
  for (const folderId of [...sourceFolders, target.id]) {
    updateFolderCounts(folderId, countFolder(folderId))
  }
  ctx.emitMessageChange()
  return { moved, failed }
}

/** 服务器邮件 → 本地文件夹的复制：源邮件与服务器副本都不动，只复制一份到本地 */
export async function copyToLocalFolder(
  ctx: MessageOpsContext,
  ids: string[],
  targetFolderId: string
): Promise<{ copied: number; failed: number }> {
  await ctx.ensureConnected()
  let copied = 0
  let failed = 0
  const touched = new Set<string>([targetFolderId])
  for (const id of ids) {
    if (ctx.stopped()) break
    try {
      const locator = getMessageLocator(id)
      touched.add(locator.folderId)
      // 复制到本地后没有服务器 UID：正文与附件必须先齐全，再把缓存文件复制给新行
      if (!(await ctx.fetchBodyNow(id))) throw new Error("正文未取全")
      for (const attachment of getMessageAttachments(id)) {
        const cached = await ctx.downloadAttachment(id, attachment.id)
        if (!cached) throw new Error("附件未取全")
      }
      const duplicated = duplicateMessage(id, targetFolderId, nextLocalUid(targetFolderId), Date.now())
      try {
        for (const item of duplicated.attachments) {
          const ok = await copyAttachmentCache(id, item.fromId, item.filename, duplicated.id, item.toId)
          if (!ok) throw new Error("附件缓存复制失败")
        }
      } catch (error) {
        // 本地新邮件没有服务器副本：缓存复制失败必须回滚新行，否则留下永远下不了的「未下载」附件
        deleteMessageRows([duplicated.id])
        dropMessageCaches([duplicated.id])
        throw error
      }
      copied += 1
    } catch (error) {
      failed += 1
      logger.error("[sync] copy to local failed", ctx.account.email, id, String(error))
    }
  }
  for (const folderId of touched) updateFolderCounts(folderId, countFolder(folderId))
  ctx.emitMessageChange()
  return { copied, failed }
}

/** 本地邮件 → 服务器文件夹的复制：APPEND 后本地也留一份镜像（附件缓存拷过去） */
export async function copyToServerFolder(
  ctx: MessageOpsContext,
  ids: string[],
  targetFolderId: string
): Promise<{ copied: number; failed: number }> {
  const target = getFolder(targetFolderId)
  if (!target || target.local) throw ipcError("not-found", "folder")
  await ctx.ensureConnected()
  const client = ctx.client()
  if (!client) throw ipcError("network", "未连接")
  let copied = 0
  let failed = 0
  const touched = new Set<string>([target.id])
  for (const id of ids) {
    if (ctx.stopped()) break
    try {
      const detail = getMessage(id)
      touched.add(detail.folderId)
      const uid = await appendMessage(id, target, client)
      if (typeof uid === "number") {
        const duplicated = duplicateMessage(id, target.id, uid, null)
        try {
          for (const item of duplicated.attachments) {
            const ok = await copyAttachmentCache(id, item.fromId, item.filename, duplicated.id, item.toId)
            if (!ok) throw new Error("附件缓存复制失败")
          }
        } catch (error) {
          // APPEND 已成功、服务器副本存在：只清掉本地镜像行，交给下一次对账重新拉回
          deleteMessageRows([duplicated.id])
          dropMessageCaches([duplicated.id])
          logger.warn("[sync] copy to server mirror cache failed", ctx.account.email, id, String(error))
        }
      }
      copied += 1
    } catch (error) {
      failed += 1
      logger.error("[sync] copy to server failed", ctx.account.email, target.path, id, String(error))
    }
  }
  for (const folderId of touched) updateFolderCounts(folderId, countFolder(folderId))
  ctx.emitMessageChange()
  return { copied, failed }
}

/** 服务器 → 服务器复制：IMAP COPY，按 COPYUID 建本地镜像；没有 COPYUID 就交给对账拉取 */
export async function copyServerToServer(
  ctx: MessageOpsContext,
  ids: string[],
  targetFolderId: string
): Promise<{ copied: number; failed: number }> {
  const target = getFolder(targetFolderId)
  if (!target) throw ipcError("not-found", "folder")
  await ctx.ensureConnected()
  const client = ctx.client()
  if (!client) throw ipcError("network", "未连接")
  const locators = messageLocators(ids).filter((item) => item.archivedAt === null && item.uid >= 1)
  const groups = new Map<string, typeof locators>()
  for (const item of locators) {
    const list = groups.get(item.folderId)
    if (list) list.push(item)
    else groups.set(item.folderId, [item])
  }
  let copied = 0
  let failed = ids.length - locators.length
  for (const [folderId, items] of groups) {
    const folder = getFolder(folderId)
    if (!folder || folder.local) {
      failed += items.length
      continue
    }
    const lock = await client.getMailboxLock(folder.path)
    try {
      const response = await client.messageCopy(items.map((item) => item.uid).join(","), target.path, {
        uid: true
      })
      const uidMap = response ? response.uidMap : undefined
      for (const item of items) {
        const nextUid = uidMap ? uidMap.get(item.uid) : undefined
        if (typeof nextUid === "number") {
          duplicateMessage(item.id, target.id, nextUid, null)
        }
        copied += 1
      }
    } catch (error) {
      failed += items.length
      logger.error("[sync] copy failed", ctx.account.email, folder.path, "->", target.path, String(error))
    } finally {
      lock.release()
    }
  }
  updateFolderCounts(target.id, countFolder(target.id))
  ctx.emitMessageChange()
  return { copied, failed }
}

/** 本地发起的删除：默认进垃圾箱（可恢复），永久删除才 EXPUNGE。 */
export async function deleteMessages(
  ctx: MessageOpsContext,
  ids: string[],
  permanent: boolean
): Promise<{ deleted: number; failed: number }> {
  const locators = messageLocators(ids)
  // 本地归档的邮件服务器上已经没有副本：直接删本地行，不走垃圾箱/EXPUNGE
  const archived = locators.filter((item) => item.archivedAt !== null)
  const live = locators.filter((item) => item.archivedAt === null)
  if (live.length > 0) await ctx.ensureConnected()
  if (archived.length > 0) {
    const archivedIds = archived.map((item) => item.id)
    dropMessageCaches(archivedIds)
    deleteMessageRows(archivedIds)
  }
  const trash = listFolders(ctx.account.id).find((folder) => folder.role === "trash")
  let result: { deleted: number; failed: number } = { deleted: 0, failed: 0 }
  if (live.length > 0) {
    if (!permanent && trash) {
      // 已在垃圾箱里的邮件直接永久删除，否则「删除」按不出效果
      const already = live.filter((item) => item.folderId === trash.id)
      const rest = live.filter((item) => item.folderId !== trash.id)
      const moved = await moveByFolder(ctx, rest, trash)
      const purged = await purgeByFolder(ctx, already)
      result = { deleted: moved.moved + purged.deleted, failed: moved.failed + purged.failed }
    } else {
      result = await purgeByFolder(ctx, live)
    }
  }
  result.deleted += archived.length
  ctx.afterLocalChange(locators.map((item) => item.folderId).concat(trash ? [trash.id] : []))
  return result
}

export async function moveByFolder(
  ctx: MessageOpsContext,
  locators: { id: string; folderId: string; uid: number; messageId: string | null; archivedAt: number | null }[],
  target: Folder
): Promise<{ moved: number; failed: number }> {
  const client = ctx.client()
  // 已归档的邮件服务器上没有副本：只在本地换文件夹，合成负数 UID
  const archived = locators.filter((item) => item.archivedAt !== null)
  // 负数 UID = 无 UIDPLUS 的移动还在等对账认领；先不允许二次移动
  const pending = locators.filter((item) => item.archivedAt === null && item.uid < 1)
  const live = locators.filter((item) => item.archivedAt === null && item.uid >= 1)
  if (live.length > 0 && !client) throw ipcError("network", "未连接")
  let moved = 0
  let failed = 0
  for (const item of pending) {
    if (item.folderId === target.id) continue
    failed += 1
    logger.warn("[sync] move while pending", item.id, "等待上一笔移动被对账认领")
  }
  for (const item of archived) {
    if (item.folderId === target.id) continue
    try {
      moveMessageRow(item.id, target.id, nextLocalUid(target.id))
      moved += 1
    } catch (error) {
      failed += 1
      logger.error("[sync] move archived failed", item.id, String(error))
    }
  }
  const groups = new Map<string, { folder: Folder; items: typeof live }>()
  for (const item of live) {
    if (item.folderId === target.id) continue
    const folder = getFolder(item.folderId)
    if (!folder) continue
    let group = groups.get(folder.id)
    if (!group) {
      group = { folder, items: [] }
      groups.set(folder.id, group)
    }
    group.items.push(item)
  }
  for (const group of groups.values()) {
    if (!client) break
    const lock = await client.getMailboxLock(group.folder.path)
    try {
      const uids = group.items.map((item) => item.uid).join(",")
      // MOVE 会在源文件夹触发 EXPUNGE；本地行还要按 COPYUID 改成目标 UID，
      // 让事件先删掉源行会让 moveMessageRow 找不到行。操作期间暂停事件处理。
      const response = await ctx.withoutServerEvents(() =>
        client.messageMove(uids, target.path, { uid: true })
      )
      const uidMap = response ? response.uidMap : undefined
      for (const item of group.items) {
        const nextUid = uidMap ? uidMap.get(item.uid) : undefined
        if (typeof nextUid === "number") {
          moveMessageRow(item.id, target.id, nextUid)
        } else if (item.messageId) {
          // 无 COPYUID（QQ 等）：本地先搬到目标（合成负数 UID）并记 pending_move，
          // 目标文件夹对账看到同一 Message-ID 时回填真实 UID；正文/附件/已读都保留。
          moveMessageRow(item.id, target.id, nextLocalUid(target.id))
          upsertPendingMove({
            messageId: item.id,
            fromFolderId: group.folder.id,
            toFolderId: target.id,
            rfcMessageId: item.messageId,
            oldUid: item.uid
          })
        } else {
          // 连 Message-ID 都没有，无法回头认领：退回旧的「删本地、目标重拉」
          dropMessageCaches([item.id])
          deleteMessageRows([item.id])
        }
        moved += 1
      }
    } catch (error) {
      failed += group.items.length
      logger.error("[sync] move failed", group.folder.path, "->", target.path, String(error))
    } finally {
      lock.release()
    }
  }
  return { moved, failed }
}

async function purgeByFolder(
  ctx: MessageOpsContext,
  locators: { id: string; folderId: string; uid: number }[]
): Promise<{ deleted: number; failed: number }> {
  const client = ctx.client()
  // 负数 UID = pending_move 的本地行：服务器副本在目标箱，这里只清本地与 pending 记录
  const localOnly = locators.filter((item) => item.uid < 1)
  if (localOnly.length > 0) {
    const ids = localOnly.map((item) => item.id)
    dropMessageCaches(ids)
    deleteMessageRows(ids)
  }
  const remote = locators.filter((item) => item.uid >= 1)
  if (remote.length > 0 && !client) throw ipcError("network", "未连接")
  let deleted = localOnly.length
  let failed = 0
  if (!client) return { deleted, failed }
  const groups = new Map<string, { folder: Folder; items: typeof locators }>()
  for (const item of remote) {
    const folder = getFolder(item.folderId)
    if (!folder) continue
    let group = groups.get(folder.id)
    if (!group) {
      group = { folder, items: [] }
      groups.set(folder.id, group)
    }
    group.items.push(item)
  }
  for (const group of groups.values()) {
    const lock = await client.getMailboxLock(group.folder.path)
    try {
      const uidList = group.items.map((item) => item.uid)
      const uids = uidList.join(",")
      // QQ 对多 UID 的 EXPUNGE 不可靠：实测一次删 3 封只掉 1 封，剩下 2 封还在服务器上，
      // 本地行却已经删掉，下一轮对账又拉回来 —— 用户看到的就是「全选后只删了一条」。
      // 所以先整批删，再复查一遍 UID，剩下的逐封补删，最后按真实结果删本地行。
      const remaining = new Set<number>()
      await ctx.withoutServerEvents(async () => {
        await client.messageDelete(uids, { uid: true })
        for await (const message of client.fetch(uids, { uid: true }, { uid: true })) {
          if (typeof message.uid === "number") remaining.add(message.uid)
        }
        for (const uid of [...remaining]) {
          try {
            // 失败返回 false 不抛异常：返回 false 时再确认一次服务器上是否还在
            const ok = await client.messageDelete(String(uid), { uid: true })
            if (!ok) {
              const still = await client.fetchOne(String(uid), { flags: true }, { uid: true })
              if (still) continue
            }
            remaining.delete(uid)
          } catch (error) {
            logger.error("[sync] delete retry failed", group.folder.path, uid, String(error))
          }
        }
      })
      const gone = group.items.filter((item) => !remaining.has(item.uid))
      if (gone.length > 0) {
        const goneIds = gone.map((item) => item.id)
        dropMessageCaches(goneIds)
        deleteMessageRows(goneIds)
        ctx.forgetPendingFlags(
          group.folder.id,
          gone.map((item) => item.uid).filter((uid) => uid >= 1)
        )
      }
      deleted += gone.length
      failed += group.items.length - gone.length
      if (remaining.size > 0) {
        logger.error("[sync] delete left", remaining.size, "on server", group.folder.path)
      }
    } catch (error) {
      failed += group.items.length
      logger.error("[sync] delete failed", group.folder.path, String(error))
    } finally {
      lock.release()
    }
  }
  return { deleted, failed }
}
