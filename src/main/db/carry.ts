import { all, get, run, transaction } from "./index"

/**
 * UIDVALIDITY 重建的 carry（迁移 v19）。
 *
 * 重置前把非归档邮件的正文、已读/星标与附件元数据复制到 carry 表；重建扫描时按
 * RFC Message-ID 认领，复用旧 `message.id`（附件缓存路径的第一段就是它），
 * 正文与附件缓存都不重下。认领后删 carry；回溯到底或超过 30 天清理未认领的。
 *
 * 局限：没有 RFC Message-ID 的邮件无法认领（会按新邮件重新下载）；carry 里的正文
 * 为空时也不恢复附件元数据（正文写入会重建附件行，恢复会被覆盖）。
 */

export interface CarryClaimable {
  messageId: string | null
  /** `saveIncoming` 会优先用这个 id，保证附件缓存路径不变 */
  id?: string
  isRead?: boolean
  isFlagged?: boolean
}

interface CarryRow {
  old_id: string
  rfc_message_id: string
  is_read: number
  is_flagged: number
  has_html: number
  has_attachments: number
  snippet: string | null
  body_text: string | null
  body_html: string | null
}

/** 在「删除非归档邮件」的同一个事务里调用：把正文/状态/附件元数据搬进 carry。 */
export function stageFolderCarry(folderId: string, now = Date.now()): void {
  run(
    `INSERT OR REPLACE INTO message_carry
       (old_id, folder_id, rfc_message_id, is_read, is_flagged, has_html, has_attachments,
        snippet, body_text, body_html, created_at)
     SELECT id, folder_id, message_id, is_read, is_flagged, has_html, has_attachments,
            snippet, body_text, body_html, ?
     FROM message
     WHERE folder_id = ? AND archived_at IS NULL AND message_id IS NOT NULL`,
    now,
    folderId
  )
  run(
    `INSERT OR REPLACE INTO attachment_carry
       (id, old_message_id, filename, mime, size, content_id, local_path, part, cached_at)
     SELECT a.id, a.message_id, a.filename, a.mime, a.size, a.content_id, a.local_path,
            a.part, a.cached_at
     FROM attachment a
     JOIN message m ON m.id = a.message_id
     WHERE m.folder_id = ? AND m.archived_at IS NULL AND m.message_id IS NOT NULL`,
    folderId
  )
}

/**
 * 按 RFC Message-ID 认领 carry：命中时改写 item.id / isRead / isFlagged。
 * 同一批里重复的 Message-ID 只认领第一条；返回需要在 saveIncoming 之后恢复的旧 id。
 */
export function claimCarry(folderId: string, items: CarryClaimable[]): string[] {
  const messageIds = [
    ...new Set(
      items
        .map((item) => item.messageId)
        .filter((value): value is string => typeof value === "string" && value.length > 0)
    )
  ]
  if (messageIds.length === 0) return []
  const placeholders = messageIds.map(() => "?").join(",")
  const rows = all<CarryRow>(
    `SELECT old_id, rfc_message_id, is_read, is_flagged, has_html, has_attachments,
            snippet, body_text, body_html
     FROM message_carry
     WHERE folder_id = ? AND rfc_message_id IN (${placeholders})`,
    folderId,
    ...messageIds
  )
  const byMessageId = new Map(rows.map((row) => [row.rfc_message_id, row]))
  const used = new Set<string>()
  for (const item of items) {
    if (!item.messageId) continue
    const row = byMessageId.get(item.messageId)
    if (!row || used.has(row.old_id)) continue
    used.add(row.old_id)
    item.id = row.old_id
    item.isRead = row.is_read !== 0
    item.isFlagged = row.is_flagged !== 0
  }
  return [...used]
}

/**
 * 在 saveIncoming 之后调用：把 carry 里的正文与附件元数据恢复到新行（旧 id）。
 * 当前行已经有正文时不覆盖；没有正文时先恢复正文，再补附件行，避免后续
 * `setMessageBody` 重建附件时把缓存标记冲掉。
 */
export function restoreCarry(folderId: string, oldIds: string[]): void {
  if (oldIds.length === 0) return
  transaction(() => {
    for (const oldId of oldIds) {
      const carry = get<CarryRow>(
        `SELECT old_id, rfc_message_id, is_read, is_flagged, has_html, has_attachments,
                snippet, body_text, body_html
         FROM message_carry WHERE old_id = ? AND folder_id = ?`,
        oldId,
        folderId
      )
      if (!carry) continue
      const current = get<{ body_text: string | null; body_html: string | null }>(
        "SELECT body_text, body_html FROM message WHERE id = ? AND folder_id = ?",
        oldId,
        folderId
      )
      if (!current) {
        // 新行没有落成（例如重复 Message-ID 的第二条）：丢掉 carry，避免无限挂起
        run("DELETE FROM message_carry WHERE old_id = ?", oldId)
        continue
      }
      const hasBody = current.body_text !== null || current.body_html !== null
      if (!hasBody) {
        run(
          `UPDATE message SET
             body_text = ?, body_html = ?, has_html = ?, has_attachments = ?,
             snippet = COALESCE(snippet, ?)
           WHERE id = ?`,
          carry.body_text,
          carry.body_html,
          carry.has_html,
          carry.has_attachments,
          carry.snippet,
          oldId
        )
        const existing = get<{ c: number }>(
          "SELECT COUNT(*) AS c FROM attachment WHERE message_id = ?",
          oldId
        )
        if (Number(existing?.c ?? 0) === 0) {
          run(
            `INSERT OR REPLACE INTO attachment
               (id, message_id, filename, mime, size, content_id, local_path, part, cached_at)
             SELECT id, ?, filename, mime, size, content_id, local_path, part, cached_at
             FROM attachment_carry WHERE old_message_id = ?`,
            oldId,
            oldId
          )
        }
      }
      run("DELETE FROM message_carry WHERE old_id = ?", oldId)
    }
  })
}

/** 回溯到底或确认不再需要 carry 时清掉这个文件夹的残留。 */
export function clearFolderCarry(folderId: string): void {
  run("DELETE FROM message_carry WHERE folder_id = ?", folderId)
}

/** 清理超过 N 天仍未认领的 carry（文件夹可能长期没回溯到底）。 */
export function pruneCarry(days = 30, now = Date.now()): void {
  run("DELETE FROM message_carry WHERE created_at < ?", now - days * 24 * 60 * 60 * 1000)
}
