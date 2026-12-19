import { randomUUID } from "node:crypto"
import { ipcError } from "@shared/errors"
import type { Address, Attachment, FolderUsage, MessageDetail, MessageSummary, SearchOptions } from "@shared/types"
import { all, get, run, transaction } from "./index"
import { claimCarry, restoreCarry, stageFolderCarry } from "./carry"
import { deletePendingMove, pendingMovesForTarget, type PendingMove } from "./pending"

/** 同步层交给数据层的原始字段，id / folder_id 由这里补齐。 */
export interface IncomingMessage {
  /** UIDVALIDITY 重建认领时复用旧行 id（附件缓存路径依赖它）；普通同步不传 */
  id?: string
  uid: number
  messageId: string | null
  subject: string | null
  fromName: string | null
  fromAddr: string | null
  to: Address[]
  cc: Address[]
  sentAt: number | null
  size: number | null
  isRead: boolean
  isFlagged: boolean
  hasHtml: boolean
  hasAttachments: boolean
  snippet: string | null
}

interface MessageRow {
  rowid?: number
  id: string
  folder_id: string
  uid: number
  message_id: string | null
  subject: string | null
  from_name: string | null
  from_addr: string | null
  to_json: string | null
  cc_json: string | null
  sent_at: number | null
  size: number | null
  is_read: number
  is_flagged: number
  has_html: number
  has_attachments: number
  snippet: string | null
  body_text: string | null
  body_html: string | null
  archived_at: number | null
}

interface AttachmentRow {
  id: string
  message_id: string
  filename: string | null
  mime: string | null
  size: number | null
  content_id: string | null
  local_path: string | null
  part: string | null
  cached_at: number | null
}

const parseAddresses = (json: string | null): Address[] => {
  if (!json) return []
  try {
    const value = JSON.parse(json) as unknown
    if (!Array.isArray(value)) return []
    return value.filter((item): item is Address => typeof item === "object" && item !== null && "address" in item)
  } catch {
    return []
  }
}

/** 列表 / 搜索只要摘要列：`SELECT *` 会把 body_html（上限 24MB）也读出来，切文件夹会明显变慢 */
type MessageSummaryRow = Pick<
  MessageRow,
  | "id"
  | "folder_id"
  | "uid"
  | "message_id"
  | "subject"
  | "from_name"
  | "from_addr"
  | "to_json"
  | "cc_json"
  | "sent_at"
  | "size"
  | "is_read"
  | "is_flagged"
  | "has_html"
  | "has_attachments"
  | "snippet"
  | "archived_at"
>
const SUMMARY_COLUMNS =
  "m.id, m.folder_id, m.uid, m.message_id, m.subject, m.from_name, m.from_addr, m.to_json, m.cc_json, " +
  "m.sent_at, m.size, m.is_read, m.is_flagged, m.has_html, m.has_attachments, m.snippet, m.archived_at"
const toSummary = (row: MessageSummaryRow): MessageSummary => ({
  id: row.id,
  folderId: row.folder_id,
  uid: row.uid,
  messageId: row.message_id,
  subject: row.subject,
  fromName: row.from_name,
  fromAddr: row.from_addr,
  to: parseAddresses(row.to_json),
  cc: parseAddresses(row.cc_json),
  sentAt: row.sent_at,
  size: row.size,
  isRead: row.is_read === 1,
  isFlagged: row.is_flagged === 1,
  hasHtml: row.has_html === 1,
  hasAttachments: row.has_attachments === 1,
  snippet: row.snippet,
  archivedAt: row.archived_at ?? null
})

const toAttachment = (row: AttachmentRow): Attachment => ({
  id: row.id,
  messageId: row.message_id,
  filename: row.filename,
  mime: row.mime,
  size: row.size,
  contentId: row.content_id,
  localPath: row.local_path,
  cachedAt: row.cached_at,
  part: row.part
})

/**
 * 一次返回该文件夹的全部邮件（按时间倒序）：本地库已经全量下载，界面不再分页。
 * 列表只读 header + snippet，正文由 get() 懒加载（PRD 7.6）。
 */
export function listMessages(folderId: string): MessageSummary[] {
  return all<MessageSummaryRow>(
    `SELECT ${SUMMARY_COLUMNS} FROM message m WHERE m.folder_id = ? ORDER BY m.sent_at DESC, m.rowid DESC`,
    folderId
  ).map(toSummary)
}

/**
 * 按 id 取摘要（不读正文）：附件管理页「打开所属邮件」用，避免为一封跨文件夹的信
 * 把 24MB 的 body_html 拉进内存。
 */
export function getMessageSummary(id: string): MessageSummary | null {
  const row = get<MessageSummaryRow>(`SELECT ${SUMMARY_COLUMNS} FROM message m WHERE m.id = ?`, id)
  return row ? toSummary(row) : null
}

export function getMessage(id: string): MessageDetail {
  const row = get<MessageRow>("SELECT * FROM message WHERE id = ?", id)
  if (!row) throw ipcError("not-found", "message")
  const attachments = all<AttachmentRow>(
    "SELECT * FROM attachment WHERE message_id = ? ORDER BY filename ASC",
    id
  ).map(toAttachment)
  return { ...toSummary(row), bodyText: row.body_text, bodyHtml: row.body_html, attachments }
}

/** 只取附件元数据（自动预取批量跑时不必把 24MB 的 body_html 读进内存）。 */
export function getMessageAttachments(messageId: string): Attachment[] {
  return all<AttachmentRow>(
    "SELECT * FROM attachment WHERE message_id = ? ORDER BY filename ASC",
    messageId
  ).map(toAttachment)
}

/** 下载附件时需要文件名与 mime，单独取一条，避免整封信的 detail 往返。 */
export function getAttachment(id: string): Attachment | null {
  const row = get<AttachmentRow>("SELECT * FROM attachment WHERE id = ?", id)
  return row ? toAttachment(row) : null
}

/** 记下已保存到本地磁盘的副本（PRD FR-04.5：不把附件二进制塞进库）。 */
export function setAttachmentPath(id: string, localPath: string): void {
  run("UPDATE attachment SET local_path = ? WHERE id = ?", localPath, id)
}

const boolean = (value: boolean) => (value ? 1 : 0)

export function setRead(ids: string[], read: boolean): void {
  if (ids.length === 0) return
  const placeholders = ids.map(() => "?").join(",")
  run(`UPDATE message SET is_read = ? WHERE id IN (${placeholders})`, boolean(read), ...ids)
}

/** 整个文件夹标为已读（本地）；服务器侧由引擎一次性 STORE 1:* +FLAGS \Seen。 */
export function markFolderReadRows(folderId: string): void {
  run("UPDATE message SET is_read = 1 WHERE folder_id = ? AND is_read = 0", folderId)
}

export function setFlagged(ids: string[], flagged: boolean): void {
  if (ids.length === 0) return
  const placeholders = ids.map(() => "?").join(",")
  run(`UPDATE message SET is_flagged = ? WHERE id IN (${placeholders})`, boolean(flagged), ...ids)
}

/**
 * QRESYNC / CONDSTORE 的 flags 事件：按服务器 UID 对齐已读与星标。
 * 返回是否命中本地行；服务器上还没落库的 UID 直接忽略（等头部同步）。
 */
export function updateFlagsByUid(
  folderId: string,
  uid: number,
  isRead: boolean,
  isFlagged: boolean
): boolean {
  const row = get<{ id: string }>(
    "SELECT id FROM message WHERE folder_id = ? AND uid = ?",
    folderId,
    uid
  )
  if (!row) return false
  run(
    "UPDATE message SET is_read = ?, is_flagged = ? WHERE id = ?",
    boolean(isRead),
    boolean(isFlagged),
    row.id
  )
  return true
}

/**
 * QRESYNC VANISHED：按 UID 删本地行，返回被删的 message id（调用方清附件缓存）。
 * 归档行是负数合成 UID，永远不会命中服务器 UID；这里再显式排除一次，避免误删唯一副本。
 */
export function deleteMessageByUid(folderId: string, uid: number): string | null {
  if (!Number.isFinite(uid) || uid < 1) return null
  const row = get<{ id: string }>(
    "SELECT id FROM message WHERE folder_id = ? AND uid = ? AND archived_at IS NULL",
    folderId,
    uid
  )
  if (!row) return null
  run("DELETE FROM message WHERE id = ?", row.id)
  return row.id
}

const INSERT_INCOMING =
  "INSERT INTO message (id, folder_id, uid, message_id, subject, from_name, from_addr, to_json, cc_json, " +
  "sent_at, size, is_read, is_flagged, has_html, has_attachments, snippet) " +
  "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) " +
  "ON CONFLICT(folder_id, uid) DO UPDATE SET " +
  "message_id = excluded.message_id, subject = excluded.subject, from_name = excluded.from_name, " +
  "from_addr = excluded.from_addr, to_json = excluded.to_json, cc_json = excluded.cc_json, " +
  "sent_at = excluded.sent_at, size = excluded.size, is_read = excluded.is_read, " +
  "is_flagged = excluded.is_flagged, has_html = excluded.has_html, " +
  "has_attachments = excluded.has_attachments, " +
  "snippet = COALESCE(message.snippet, excluded.snippet)"

/**
 * 批量写入一批 UID，返回新增条数（已存在的只更新 flags / 摘要）。
 * 已落库的正文不会被覆盖，避免重复同步冲掉懒加载内容。
 */
export function saveIncoming(folderId: string, items: IncomingMessage[]): number {
  if (items.length === 0) return 0
  return transaction(() => {
    const uids = items.map((item) => item.uid)
    const placeholders = uids.map(() => "?").join(",")
    const existing = new Set(
      all<{ uid: number }>(
        "SELECT uid FROM message WHERE folder_id = ? AND uid IN (" + placeholders + ")",
        folderId,
        ...uids
      ).map((row) => row.uid)
    )
    for (const item of items) {
      run(
        INSERT_INCOMING,
        item.id ?? randomUUID(),
        folderId,
        item.uid,
        item.messageId,
        item.subject,
        item.fromName,
        item.fromAddr,
        JSON.stringify(item.to),
        JSON.stringify(item.cc),
        item.sentAt,
        item.size,
        boolean(item.isRead),
        boolean(item.isFlagged),
        boolean(item.hasHtml),
        boolean(item.hasAttachments),
        item.snippet
      )
    }
    return items.filter((item) => !existing.has(item.uid)).length
  })
}

/**
 * 同步写入口：先认领无 UIDPLUS 移动留下的 pending 行，再按 RFC Message-ID 认领
 * UIDVALIDITY carry（复用旧 id/已读星标），落库后恢复正文与附件元数据。
 *
 * pending 必须在插入前认领：增量同步/回溯往往比对账先看到目标箱里的服务器副本，
 * 直接插入会留下「负数 UID 的 pending 行 + 真实 UID 的新行」两份。
 */
export function saveIncomingWithCarry(folderId: string, items: IncomingMessage[]): number {
  if (items.length === 0) return 0
  const fresh = claimPendingMoves(folderId, items)
  const claimed = claimCarry(folderId, fresh)
  const added = saveIncoming(folderId, fresh)
  if (claimed.length > 0) restoreCarry(folderId, claimed)
  return added
}

/** 插入前按 RFC Message-ID 认领 pending_move；返回还需要真正插入的条目。 */
function claimPendingMoves(folderId: string, items: IncomingMessage[]): IncomingMessage[] {
  const pending = pendingMovesForTarget(folderId).filter((row) => row.rfcMessageId)
  if (pending.length === 0) return items
  const byMessageId = new Map(pending.map((row) => [row.rfcMessageId as string, row]))
  const rest: IncomingMessage[] = []
  for (const item of items) {
    const move = item.messageId ? byMessageId.get(item.messageId) : undefined
    if (!move) {
      rest.push(item)
      continue
    }
    byMessageId.delete(item.messageId as string)
    try {
      adoptPendingMove(move, folderId, item.uid)
    } catch {
      // 回填失败（例如并发改了行）：退回按新邮件插入，pending 留给下一轮对账
      rest.push(item)
    }
  }
  return rest
}

/**
 * 把 pending 行回填成目标箱里的真实 UID。
 * 如果回填前已经有一行占着这个 UID（旧版本先插入过），删掉那一行——
 * pending 行带着正文/附件缓存与已读态，信息更全。
 */
function adoptPendingMove(move: PendingMove, folderId: string, uid: number): void {
  transaction(() => {
    const clash = get<{ id: string }>(
      "SELECT id FROM message WHERE folder_id = ? AND uid = ? AND id <> ?",
      folderId,
      uid,
      move.messageId
    )
    if (clash) run("DELETE FROM message WHERE id = ?", clash.id)
    run("UPDATE message SET folder_id = ?, uid = ? WHERE id = ?", folderId, uid, move.messageId)
    deletePendingMove(move.messageId)
  })
}

/**
 * 对账兜底：目标箱里已经存在同一 RFC Message-ID 的真实 UID 行时，直接认领 pending。
 * 用于修复「增量先插入、对账还没认领」的窗口，以及旧版本留下的重复行。
 */
export function settlePendingMoves(folderId: string): number {
  const pending = pendingMovesForTarget(folderId).filter((row) => row.rfcMessageId)
  let settled = 0
  for (const move of pending) {
    const own = get<{ uid: number }>("SELECT uid FROM message WHERE id = ?", move.messageId)
    if (!own) {
      // 消息行已经不在了（永久删除/重置），等待认领的记录没有意义
      deletePendingMove(move.messageId)
      continue
    }
    if (own.uid >= 1) {
      // 行已经拿到真实 UID（其它路径回填过），只清记录
      deletePendingMove(move.messageId)
      settled += 1
      continue
    }
    const clash = get<{ id: string; uid: number }>(
      `SELECT id, uid FROM message
       WHERE folder_id = ? AND message_id = ? AND uid >= 1 AND id <> ?
       LIMIT 1`,
      folderId,
      move.rfcMessageId,
      move.messageId
    )
    if (!clash) continue
    try {
      adoptPendingMove(move, folderId, clash.uid)
      settled += 1
    } catch {
      // 留给下一轮对账
    }
  }
  return settled
}

/** 对账用：把文件夹里所有已落库邮件的 UID 索引出来，key 是 UID。 */
export interface LocalUidRow {
  id: string
  uid: number
  messageId: string | null
  isRead: number
  isFlagged: number
  /** 本地归档：服务器上已经没有这条 UID，对账不能把它当「已删除」 */
  archivedAt: number | null
}

export function folderUidIndex(folderId: string): Map<number, LocalUidRow> {
  const rows = all<{
    id: string
    uid: number
    message_id: string | null
    is_read: number
    is_flagged: number
    archived_at: number | null
  }>("SELECT id, uid, message_id, is_read, is_flagged, archived_at FROM message WHERE folder_id = ?", folderId)
  const index = new Map<number, LocalUidRow>()
  for (const row of rows) {
    index.set(row.uid, {
      id: row.id,
      uid: row.uid,
      messageId: row.message_id,
      isRead: row.is_read,
      isFlagged: row.is_flagged,
      archivedAt: row.archived_at
    })
  }
  return index
}

/** 本地发起的移动/删除要知道每条邮件在哪个文件夹、UID 多少。 */
export function messageLocators(
  ids: string[]
): { id: string; folderId: string; uid: number; messageId: string | null; archivedAt: number | null }[] {
  if (ids.length === 0) return []
  const placeholders = ids.map(() => "?").join(",")
  return all<{
    id: string
    folderId: string
    uid: number
    messageId: string | null
    archivedAt: number | null
  }>(
    "SELECT id, folder_id AS folderId, uid, message_id AS messageId, archived_at AS archivedAt FROM message WHERE id IN (" +
      placeholders +
      ")",
    ...ids
  )
}

/** 归档邮件在本地换文件夹时用的合成 UID：负数，永不与服务器 UID 撞车。 */
export function nextLocalUid(folderId: string): number {
  const row = get<{ uid: number | null }>("SELECT MIN(uid) AS uid FROM message WHERE folder_id = ?", folderId)
  const min = row?.uid ?? 0
  return min < 0 ? min - 1 : -1
}

/** 服务器上同一封邮件换了文件夹（移动）：保留本地行 id，只改 folder_id/uid，
 * 正文缓存、已读、星标、附件元数据都不会丢。 */
export function moveMessageRow(
  id: string,
  folderId: string,
  uid: number,
  flags?: { isRead?: boolean; isFlagged?: boolean }
): void {
  run(
    "UPDATE message SET folder_id = ?, uid = ?, is_read = COALESCE(?, is_read), is_flagged = COALESCE(?, is_flagged) WHERE id = ?",
    folderId,
    uid,
    flags?.isRead === undefined ? null : boolean(flags.isRead),
    flags?.isFlagged === undefined ? null : boolean(flags.isFlagged),
    id
  )
}

/** APPEND 回服务器成功：行改到服务器文件夹并清掉归档标记（本地缓存保留） */
export function moveMessageToServerRow(id: string, folderId: string, uid: number): void {
  run("UPDATE message SET folder_id = ?, uid = ?, archived_at = NULL WHERE id = ?", folderId, uid, id)
}

/**
 * 复制一封邮件到目标文件夹：新行（新 id）+ 新附件元数据。
 * 返回附件 id 映射，调用方负责把缓存文件也复制过去（否则新行打开附件会去服务器取）。
 * 服务器端的复制由 IMAP COPY / APPEND 完成，这里只负责本地镜像。
 */
export interface DuplicateMessageResult {
  id: string
  attachments: { fromId: string; toId: string; filename: string | null }[]
}

export function duplicateMessage(
  sourceId: string,
  targetFolderId: string,
  uid: number,
  archivedAt: number | null
): DuplicateMessageResult {
  const row = get<MessageRow>("SELECT * FROM message WHERE id = ?", sourceId)
  if (!row) throw ipcError("not-found", "message")
  const id = randomUUID()
  const attachments: DuplicateMessageResult["attachments"] = []
  transaction(() => {
    run(
      `INSERT INTO message (id, folder_id, uid, message_id, subject, from_name, from_addr, to_json, cc_json,
         sent_at, size, flags_json, is_read, is_flagged, has_html, has_attachments, snippet, body_text, body_html, archived_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      targetFolderId,
      uid,
      row.message_id,
      row.subject,
      row.from_name,
      row.from_addr,
      row.to_json,
      row.cc_json,
      row.sent_at,
      row.size,
      null,
      row.is_read,
      row.is_flagged,
      row.has_html,
      row.has_attachments,
      row.snippet,
      row.body_text,
      row.body_html,
      archivedAt
    )
    for (const attachment of all<AttachmentRow>("SELECT * FROM attachment WHERE message_id = ?", sourceId)) {
      const toId = randomUUID()
      run(
        "INSERT INTO attachment (id, message_id, filename, mime, size, content_id, local_path, part, cached_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, NULL)",
        toId,
        id,
        attachment.filename,
        attachment.mime,
        attachment.size,
        attachment.content_id,
        attachment.part
      )
      attachments.push({ fromId: attachment.id, toId, filename: attachment.filename })
    }
  })
  return { id, attachments }
}

/** 服务器已删除 / 本地彻底删除：连带 attachment（外键 ON DELETE CASCADE）与 FTS 索引一起清掉。 */
export function deleteMessages(ids: string[]): void {
  if (ids.length === 0) return
  const placeholders = ids.map(() => "?").join(",")
  run("DELETE FROM message WHERE id IN (" + placeholders + ")", ...ids)
}

/** 删除文件夹 / UIDVALIDITY 变化前先取 id：附件缓存按 messageId 建目录，要跟着删。 */
export function messageIdsInFolder(folderId: string, includeArchived = true): string[] {
  return all<{ id: string }>(
    includeArchived
      ? "SELECT id FROM message WHERE folder_id = ?"
      : "SELECT id FROM message WHERE folder_id = ? AND archived_at IS NULL",
    folderId
  ).map((row) => row.id)
}

/**
 * UIDVALIDITY 变化：服务器 UID 全部失效，整箱重拉。本地归档的行是唯一副本，必须留下，
 * 但它们原来的 UID 可能与新 UID 撞车 —— 先改成大负数，再清掉非归档行。
 */
export function resetFolderAfterUidValidity(folderId: string): void {
  transaction(() => {
    // 先把正文/已读/星标/附件元数据搬进 carry：重建时按 Message-ID 认领，不重下
    stageFolderCarry(folderId)
    const archived = all<{ id: string; rowid: number }>(
      "SELECT id, rowid FROM message WHERE folder_id = ? AND archived_at IS NOT NULL",
      folderId
    )
    for (const row of archived) {
      run("UPDATE message SET uid = ? WHERE id = ?", -(1_000_000_000 + row.rowid), row.id)
    }
    run("DELETE FROM message WHERE folder_id = ? AND archived_at IS NULL", folderId)
  })
}

/** 删除账户前先取 id（账户删除靠外键级联，不会走上面的删除路径）。 */
export function messageIdsInAccount(accountId: string): string[] {
  return all<{ id: string }>(
    "SELECT m.id FROM message m JOIN folder f ON f.id = m.folder_id WHERE f.account_id = ?",
    accountId
  ).map((row) => row.id)
}

export function setReadById(id: string, read: boolean): void {
  run("UPDATE message SET is_read = ? WHERE id = ?", boolean(read), id)
}

/** UIDVALIDITY 变化时整箱清空重拉（PRD FR-05.4）。 */
export function clearFolderMessages(folderId: string): void {
  run("DELETE FROM message WHERE folder_id = ?", folderId)
}

/** 目录计数以本地库为准，避免服务器 STATUS 与本地差集打架。 */
/** 托盘角标用：全库未读总数（所有账户所有文件夹）。 */
export function countUnread(): number {
  // 只数用户选择显示的文件夹：隐藏文件夹的未读不该留在托盘角标上
  const row = get<{ c: number }>(
    "SELECT COUNT(*) AS c FROM message m JOIN folder f ON f.id = m.folder_id WHERE f.enabled = 1 AND m.is_read = 0"
  )
  return row ? Number(row.c) : 0
}

/** 通知气泡用：某文件夹里最新的一封（按 sent_at，缺时间用 rowid）。 */
export function latestInFolder(
  folderId: string
): {
  id: string
  subject: string | null
  fromName: string | null
  fromAddr: string | null
  snippet: string | null
  sentAt: number | null
} | null {
  return (
    get<{
      id: string
      subject: string | null
      fromName: string | null
      fromAddr: string | null
      snippet: string | null
      sentAt: number | null
    }>(
      "SELECT id, subject, from_name AS fromName, from_addr AS fromAddr, snippet, sent_at AS sentAt FROM message WHERE folder_id = ? ORDER BY COALESCE(sent_at, 0) DESC, rowid DESC LIMIT 1",
      folderId
    ) ?? null
  )
}

/**
 * 侧栏角标：按文件夹统计未读。以本地库为准，和列表里的未读态同源，
 * 避免「服务器 STATUS 的 unseen」在本地已读后仍然偏大（选中/未选中数字不一致）。
 */
export function unreadCountsByFolder(): Record<string, number> {
  const rows = all<{ folderId: string; unread: number }>(
    "SELECT folder_id AS folderId, COUNT(*) AS unread FROM message WHERE is_read = 0 GROUP BY folder_id"
  )
  const result: Record<string, number> = {}
  for (const row of rows) result[row.folderId] = Number(row.unread)
  return result
}

export function countFolder(folderId: string): { total: number; unread: number } {
  const row = get<{ total: number; unread: number }>(
    "SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN is_read = 0 THEN 1 ELSE 0 END), 0) AS unread FROM message WHERE folder_id = ?",
    folderId
  )
  return { total: row?.total ?? 0, unread: row?.unread ?? 0 }
}

/**
 * 邮箱管理：按文件夹统计本地邮件数与「邮件本体 + 附件」体积（2026-12-04 用户要求含附件）。
 *
 * 本体：有缓存的正文时取正文列的实际字节数（有 HTML 取 HTML，否则取纯文本，
 * 不把同一封的 plain/html 两份相加）；正文还没缓存（新同步、尚未预下载）时退回
 * `RFC822.SIZE − 附件解码尺寸` 估算，避免整箱显示 0 B。
 * 附件：按 `attachment.size`（服务器声明的解码尺寸）逐封求和后叠加，与本地是否已缓存无关。
 * `length(CAST(x AS BLOB))` 按 UTF-8 字节算，和磁盘占用一致（纯 `length()` 会返回字符数）。
 */
export function folderUsage(accountId: string): FolderUsage[] {
  return all<{ folder_id: string; count: number; bytes: number }>(
    `SELECT m.folder_id AS folder_id,
            COUNT(*) AS count,
            COALESCE(SUM(
              COALESCE(m.body_bytes, MAX(0, COALESCE(m.size, 0) - COALESCE(att.bytes, 0)))
              + COALESCE(att.bytes, 0)
            ), 0) AS bytes
     FROM message m
     JOIN folder f ON f.id = m.folder_id
     LEFT JOIN (
       SELECT message_id, SUM(size) AS bytes
       FROM attachment
       WHERE size IS NOT NULL
       GROUP BY message_id
     ) att ON att.message_id = m.id
     WHERE f.account_id = ?
     GROUP BY m.folder_id`,
    accountId
  ).map((row) => ({ folderId: row.folder_id, count: Number(row.count), bytes: Number(row.bytes) }))
}

/** 历史行还没算过 body_bytes：后台维护链分批回填，避免打开邮箱管理时全表读正文。 */
export function messagesMissingBodyBytes(
  accountId: string,
  limit: number
): { id: string; bytes: number }[] {
  return all<{ id: string; body_text: string | null; body_html: string | null }>(
    `SELECT m.id, m.body_text, m.body_html FROM message m
     JOIN folder f ON f.id = m.folder_id
     WHERE f.account_id = ? AND m.body_bytes IS NULL
       AND (m.body_html IS NOT NULL OR m.body_text IS NOT NULL)
     LIMIT ?`,
    accountId,
    limit
  ).map((row) => ({ id: row.id, bytes: bodyBytesOf(row.body_text, row.body_html) }))
}

export function setMessageBodyBytes(id: string, bytes: number): void {
  run("UPDATE message SET body_bytes = ? WHERE id = ?", bytes, id)
}

/** 分批删除一个文件夹的本地行（+ FTS 触发器），调用方在批次之间让出事件循环。 */
export function deleteMessagesInFolderChunk(folderId: string, limit = 800): number {
  const rows = all<{ id: string }>("SELECT id FROM message WHERE folder_id = ? LIMIT ?", folderId, limit)
  if (rows.length === 0) return 0
  const placeholders = rows.map(() => "?").join(",")
  transaction(() => {
    run(`DELETE FROM message WHERE id IN (${placeholders})`, ...rows.map((row) => row.id))
  })
  return rows.length
}

/** 该文件夹已落库的最小 UID，历史回溯从这里往前翻；空文件夹返回 null。 */
export function oldestUid(folderId: string): number | null {
  const row = get<{ uid: number | null }>("SELECT MIN(uid) AS uid FROM message WHERE folder_id = ?", folderId)
  return row?.uid ?? null
}

/** 正文懒加载需要知道这条邮件在哪个文件夹、UID 多少。 */
export function getMessageLocator(id: string): { folderId: string; uid: number; hasBody: boolean } {
  const row = get<{ folder_id: string; uid: number; body_text: string | null; body_html: string | null; has_html: number }>(
    "SELECT folder_id, uid, body_text, body_html, has_html FROM message WHERE id = ?",
    id
  )
  if (!row) throw ipcError("not-found", "message")
  // 声明为 HTML 却只有纯文本，说明是加 body_html 列之前缓存的老邮件，再取一次
  const missingHtml = row.has_html === 1 && row.body_html === null
  return { folderId: row.folder_id, uid: row.uid, hasBody: row.body_text !== null && !missingHtml }
}

/** 附件删除保护：归档邮件的附件是服务器上已经删掉的唯一副本。 */
export function isMessageArchived(id: string): boolean {
  const row = get<{ archived_at: number | null }>("SELECT archived_at FROM message WHERE id = ?", id)
  return Boolean(row?.archived_at)
}

/** 库里的正文是否完整：缺纯文本，或缺 HTML 正文（老数据只缓存了纯文本）都算缺。 */
export function needsBody(id: string): boolean {
  return !getMessageLocator(id).hasBody
}

/** 同步层用 BODYSTRUCTURE 重新判定后回写「有没有附件」。 */
export function setHasAttachments(id: string, has: boolean): void {
  run("UPDATE message SET has_attachments = ? WHERE id = ?", boolean(has), id)
}

/** 用原始 To/Cc 头重新写一次收件人（ENVELOPE 没有真实姓名时的一次性修正）。 */
export function setRecipients(id: string, to: Address[], cc: Address[]): void {
  run("UPDATE message SET to_json = ?, cc_json = ? WHERE id = ?", JSON.stringify(to), JSON.stringify(cc), id)
}

/** 同步时批量预下载正文：UID → 本地 id，正文只能按 id 写。 */
export function messageIdsByUids(folderId: string, uids: number[]): Map<number, string> {
  const result = new Map<number, string>()
  if (uids.length === 0) return result
  const placeholders = uids.map(() => "?").join(",")
  const rows = all<{ id: string; uid: number }>(
    `SELECT id, uid FROM message WHERE folder_id = ? AND uid IN (${placeholders})`,
    folderId,
    ...uids
  )
  for (const row of rows) result.set(row.uid, row.id)
  return result
}

/** 从一批 id 里挑出还没有正文的（重复同步时不要覆盖已有正文与附件本地路径）。 */
export function idsNeedingBody(ids: string[]): Set<string> {
  if (ids.length === 0) return new Set()
  const placeholders = ids.map(() => "?").join(",")
  const rows = all<{ id: string }>(
    `SELECT id FROM message
     WHERE id IN (${placeholders}) AND (body_text IS NULL OR (has_html = 1 AND body_html IS NULL))`,
    ...ids
  )
  return new Set(rows.map((row) => row.id))
}

/** 摘要缺失但正文已在库里（老数据）：本地就能补，不必再联网。 */
export function messagesMissingSnippet(
  limit: number
): { id: string; bodyText: string | null; bodyHtml: string | null }[] {
  return all<{ id: string; body_text: string | null; body_html: string | null }>(
    `SELECT id, body_text, body_html FROM message
     WHERE (snippet IS NULL OR snippet = '')
       AND body_text IS NOT NULL AND TRIM(body_text) <> ''
     LIMIT ?`,
    limit
  ).map((row) => ({ id: row.id, bodyText: row.body_text, bodyHtml: row.body_html }))
}

export function setSnippet(id: string, snippet: string): void {
  run("UPDATE message SET snippet = ? WHERE id = ?", snippet, id)
}

/**
 * 一次同步开始时先数一下本账户有多少封缺正文，给进度条用。
 * 必须按账户取：多账户同时 bootstrap 时，拿全库计数会让两个引擎抢同一批行、
 * 甚至用 A 的连接去开 B 的文件夹（INBOX 这类路径两边都存在，会写错正文）。
 */
export function countMessagesNeedingBody(accountId: string, days = 0): number {
  const cutoff = days > 0 ? Date.now() - days * 24 * 60 * 60 * 1000 : null
  const row = get<{ c: number }>(
    `SELECT COUNT(*) AS c FROM message m
     JOIN folder f ON f.id = m.folder_id
     WHERE f.account_id = ? AND f.enabled = 1
       AND (m.body_text IS NULL OR (m.has_html = 1 AND m.body_html IS NULL))
       ${cutoff === null ? "" : "AND (m.sent_at IS NULL OR m.sent_at >= ?)"}`,
    accountId,
    ...(cutoff === null ? [] : [cutoff])
  )
  return Number(row?.c ?? 0)
}

/**
 * 本账户还没有本地正文的邮件（含「声明有 HTML 但只缓存了纯文本」的老数据）。
 * 启动后的正文补齐按这个列表往前推，补完之后点开任何一封都不会再回服务器。
 */
export function messagesNeedingBody(
  accountId: string,
  limit: number,
  days = 0
): { id: string; folderId: string; uid: number }[] {
  const cutoff = days > 0 ? Date.now() - days * 24 * 60 * 60 * 1000 : null
  return all<{ id: string; folder_id: string; uid: number }>(
    `SELECT m.id, m.folder_id, m.uid FROM message m
     JOIN folder f ON f.id = m.folder_id
     WHERE f.account_id = ? AND f.enabled = 1
       AND (m.body_text IS NULL OR (m.has_html = 1 AND m.body_html IS NULL))
       ${cutoff === null ? "" : "AND (m.sent_at IS NULL OR m.sent_at >= ?)"}
     ORDER BY COALESCE(m.sent_at, 0) DESC LIMIT ?`,
    accountId,
    ...(cutoff === null ? [] : [cutoff]),
    limit
  ).map((row) => ({ id: row.id, folderId: row.folder_id, uid: row.uid }))
}

/** 旧版本把正文内嵌图算成附件：取出本账户还没按新规则复核过的邮件（有标记但没解析过附件）。 */
export function messagesNeedingAttachmentFlags(
  accountId: string,
  limit: number
): { id: string; folderId: string; uid: number }[] {
  return all<{ id: string; folder_id: string; uid: number }>(
    `SELECT m.id, m.folder_id, m.uid FROM message m
     JOIN folder f ON f.id = m.folder_id
     WHERE f.account_id = ? AND f.enabled = 1
       AND m.has_attachments = 1
       AND NOT EXISTS (SELECT 1 FROM attachment a WHERE a.message_id = m.id)
     ORDER BY m.sent_at DESC LIMIT ?`,
    accountId,
    limit
  ).map((row) => ({ id: row.id, folderId: row.folder_id, uid: row.uid }))
}

/** 正文实际字节数：HTML 优先，其次纯文本（与邮箱管理占用口径一致）。 */
const bodyBytesOf = (bodyText: string | null, bodyHtml: string | null): number =>
  Buffer.byteLength(bodyHtml ?? bodyText ?? "", "utf8")

/** 写入正文与附件元数据；snippet 只在传入时覆盖（选填：同步预下载时顺手补摘要）。 */
export function setMessageBody(
  id: string,
  bodyText: string,
  bodyHtml: string | null,
  hasHtml: boolean,
  attachments: Attachment[] = [],
  snippet?: string | null
): void {
  transaction(() => {
    run(
      "UPDATE message SET body_text = ?, body_html = ?, body_bytes = ?, has_html = ?, has_attachments = ?, snippet = COALESCE(?, snippet) WHERE id = ?",
      bodyText,
      bodyHtml,
      bodyBytesOf(bodyText, bodyHtml),
      boolean(hasHtml),
      boolean(attachments.length > 0),
      snippet?.trim() ? snippet : null,
      id
    )
    // 按 part（其次文件名）复用旧附件行：保留 id（缓存目录按 id 建）、local_path 与 cached_at，
    // 避免正文重取时把已下载附件变成「未下载」并留下孤儿缓存目录（2026-12-15）。
    // 新正文没有附件时也要清掉旧行，不能把上一版的附件留在库里。
    const previous = all<{
      id: string
      filename: string | null
      part: string | null
      local_path: string | null
      cached_at: number | null
    }>("SELECT id, filename, part, local_path, cached_at FROM attachment WHERE message_id = ?", id)
    const byPart = new Map<string, (typeof previous)[number]>()
    const byName = new Map<string, (typeof previous)[number]>()
    for (const row of previous) {
      if (row.part && !byPart.has(row.part)) byPart.set(row.part, row)
      if (row.filename && !byName.has(row.filename)) byName.set(row.filename, row)
    }
    run("DELETE FROM attachment WHERE message_id = ?", id)
    const used = new Set<string>()
    for (const item of attachments) {
      const match =
        (item.part ? byPart.get(item.part) : undefined) ??
        (item.filename ? byName.get(item.filename) : undefined)
      const reusable = match && !used.has(match.id) ? match : undefined
      if (reusable) used.add(reusable.id)
      run(
        "INSERT INTO attachment (id, message_id, filename, mime, size, content_id, local_path, part, cached_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        item.id || reusable?.id || randomUUID(),
        id,
        item.filename,
        item.mime,
        item.size,
        item.contentId,
        reusable?.local_path ?? item.localPath ?? null,
        item.part,
        reusable?.cached_at ?? null
      )
    }
  })
}

/** 正文 HTML 原样读出（补内嵌图时只改这一列，不重写 attachment 表）。 */
export function getMessageBodyHtml(id: string): string | null {
  return get<{ html: string | null }>("SELECT body_html AS html FROM message WHERE id = ?", id)?.html ?? null
}

/** 只更新正文 HTML：内嵌图补齐用，避免 setMessageBody 重插附件丢掉已下载的 local_path。 */
export function setMessageHtml(id: string, html: string): void {
  run(
    "UPDATE message SET body_html = ?, body_bytes = ?, has_html = 1 WHERE id = ?",
    html,
    Buffer.byteLength(html, "utf8"),
    id
  )
}

/** 正文里还残留 cid: 引用，说明有内嵌图当初没取到；打开时尝试补一次。 */
export function hasUnresolvedInlineImages(id: string): boolean {
  return Boolean(
    get<{ hit: number }>(
      "SELECT 1 AS hit FROM message WHERE id = ? AND has_html = 1 AND body_html LIKE '%cid:%'",
      id
    )
  )
}

/** 归档候选：只挑已读、未星标、已超过月数、且还没归档过的邮件。 */
export interface ArchiveCandidate {
  id: string
  folderId: string
  uid: number
  size: number | null
  /** 归档进度文案用；没有主题时为空 */
  subject: string | null
}

const ARCHIVE_MONTH_MS = 30 * 24 * 60 * 60 * 1000

const archiveWhere = (scope: "inbox" | "all") =>
  `f.account_id = ?
   AND f.enabled = 1
   AND m.archived_at IS NULL
   AND m.uid >= 1
   AND m.is_read = 1
   AND m.is_flagged = 0
   AND m.sent_at IS NOT NULL
   AND m.sent_at < ?
   AND (${scope === "inbox" ? "f.role = 'inbox'" : "f.role = 'inbox' OR f.role IS NULL"})`

export function archiveCandidates(
  accountId: string,
  months: number,
  scope: "inbox" | "all",
  limit: number
): ArchiveCandidate[] {
  const cutoff = Date.now() - months * ARCHIVE_MONTH_MS
  return all<{ id: string; folder_id: string; uid: number; size: number | null; subject: string | null }>(
    `SELECT m.id, m.folder_id, m.uid, m.size, m.subject FROM message m
     JOIN folder f ON f.id = m.folder_id
     WHERE ${archiveWhere(scope)}
     ORDER BY m.sent_at ASC, m.rowid ASC
     LIMIT ?`,
    accountId,
    cutoff,
    limit
  ).map((row) => ({
    id: row.id,
    folderId: row.folder_id,
    uid: row.uid,
    size: row.size,
    subject: row.subject ?? null
  }))
}

export function archivePreview(
  accountId: string,
  months: number,
  scope: "inbox" | "all"
): { total: number; bytes: number; pendingAttachments: number; pendingAttachmentBytes: number } {
  const cutoff = Date.now() - months * ARCHIVE_MONTH_MS
  const where = archiveWhere(scope)
  const mail = get<{ total: number; bytes: number }>(
    `SELECT COUNT(*) AS total, COALESCE(SUM(m.size), 0) AS bytes FROM message m
     JOIN folder f ON f.id = m.folder_id WHERE ${where}`,
    accountId,
    cutoff
  )
  const attachments = get<{ total: number; bytes: number }>(
    `SELECT COUNT(*) AS total, COALESCE(SUM(a.size), 0) AS bytes
     FROM attachment a
     JOIN message m ON m.id = a.message_id
     JOIN folder f ON f.id = m.folder_id
     WHERE ${where} AND a.cached_at IS NULL AND a.local_path IS NULL`,
    accountId,
    cutoff
  )
  return {
    total: Number(mail?.total ?? 0),
    bytes: Number(mail?.bytes ?? 0),
    pendingAttachments: Number(attachments?.total ?? 0),
    pendingAttachmentBytes: Number(attachments?.bytes ?? 0)
  }
}

/** 归档落位：写 archived_at 并搬进 MailDesk 本地文件夹（合成负数 UID，一次事务） */
export function archiveIntoLocalFolder(id: string, targetFolderId: string, at: number): void {
  transaction(() => {
    const row = get<{ uid: number | null }>(
      "SELECT MIN(uid) AS uid FROM message WHERE folder_id = ? AND id <> ?",
      targetFolderId,
      id
    )
    const min = row?.uid ?? 0
    const uid = min < 0 ? min - 1 : -1
    run("UPDATE message SET folder_id = ?, uid = ?, archived_at = ? WHERE id = ?", targetFolderId, uid, at, id)
  })
}

/**
 * 附件缓存 LRU 用：归档邮件与本地文件夹里的邮件（`folder.local = 1`），附件都是唯一副本，绝不能清。
 * 按 500 个 id 分块，避免缓存目录很多时撞 SQLite 的参数上限。
 */
export function protectedMessageIds(ids: string[]): Set<string> {
  const result = new Set<string>()
  for (let offset = 0; offset < ids.length; offset += 500) {
    const chunk = ids.slice(offset, offset + 500)
    if (chunk.length === 0) continue
    const placeholders = chunk.map(() => "?").join(", ")
    const rows = all<{ id: string }>(
      `SELECT m.id FROM message m
       JOIN folder f ON f.id = m.folder_id
       WHERE (m.archived_at IS NOT NULL OR f.local = 1) AND m.id IN (${placeholders})`,
      ...chunk
    )
    for (const row of rows) result.add(row.id)
  }
  return result
}

/** FTS5 查询串按字面量匹配，避免用户输入被当成语法（未闭合引号会直接报错）。 */
const toFtsQuery = (q: string) => `"${q.replace(/"/g, '""')}"`

const SCOPE_COLUMNS: Record<NonNullable<SearchOptions["scope"]>, string[]> = {
  // 默认「全部字段」：发件人 / 收件人+抄送 / 标题 / 正文一起匹配，避免用户第一搜就空
  all: ["m.from_name", "m.from_addr", "m.to_json", "m.cc_json", "m.subject", "m.body_text"],
  // 发件人 / 收件人是两个独立范围；收件人一并匹配抄送（cc_json），按自己的地址搜信才搜得全
  from: ["m.from_name", "m.from_addr"],
  to: ["m.to_json", "m.cc_json"],
  subject: ["m.subject"],
  body: ["m.body_text"]
}

interface SearchPlan {
  from: string
  where: string
  params: (string | number)[]
  fts: boolean
}

/** 搜索条件只构建一次：结果查询与总数查询必须用同一套 WHERE，避免「找到 N 封」和列表不一致。 */
function buildSearchPlan(q: string, opts: SearchOptions): SearchPlan {
  const filters: string[] = []
  const params: (string | number)[] = []
  if (opts.folderId) {
    filters.push("m.folder_id = ?")
    params.push(opts.folderId)
  } else {
    // 全局搜索不包含「已删除」（2026-12-19）：删除搜索结果（移入回收站）后，
    // 搜「全部」不该把刚删掉的邮件又找回来；指定 folderId 时仍可搜回收站。
    filters.push("COALESCE(f.role, '') <> 'trash'")
  }
  if (opts.accountId) {
    filters.push("f.account_id = ?")
    params.push(opts.accountId)
  }

  if (opts.scope) {
    const columns = SCOPE_COLUMNS[opts.scope]
    // LIKE 的 % _ \ 要转义，用户搜「50%」时才不会变成通配
    const like = "%" + q.replace(/[\\%_]/g, "\\$&") + "%"
    filters.push("(" + columns.map((column) => `${column} LIKE ? ESCAPE '\\'`).join(" OR ") + ")")
    for (let index = 0; index < columns.length; index += 1) params.push(like)
    return {
      from: "message m JOIN folder f ON f.id = m.folder_id",
      where: filters.join(" AND "),
      params,
      fts: false
    }
  }

  // 不限定范围时走 FTS5 全字段；中文子串想命中请带 scope
  return {
    from: "message_fts JOIN message m ON m.rowid = message_fts.rowid JOIN folder f ON f.id = m.folder_id",
    where: `message_fts MATCH ?${filters.length ? " AND " + filters.join(" AND ") : ""}`,
    params: [toFtsQuery(q), ...params],
    fts: true
  }
}

export function searchMessages(q: string, opts: SearchOptions = {}): MessageSummary[] {
  const limit = opts.limit ?? 50
  const plan = buildSearchPlan(q, opts)
  const sql = `SELECT ${SUMMARY_COLUMNS} FROM ${plan.from}
    WHERE ${plan.where}
    ORDER BY ${plan.fts ? "rank" : "m.sent_at DESC"} LIMIT ?`
  return all<MessageSummaryRow>(sql, ...plan.params, limit).map(toSummary)
}

export function countSearchMessages(q: string, opts: SearchOptions = {}): number {
  const plan = buildSearchPlan(q, opts)
  const sql = `SELECT COUNT(*) AS total FROM ${plan.from} WHERE ${plan.where}`
  return all<{ total: number }>(sql, ...plan.params)[0]?.total ?? 0
}
