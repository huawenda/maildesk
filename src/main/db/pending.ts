import { all, get, run } from "./index"

/**
 * 无 UIDPLUS 的移动保护（迁移 v20）。
 *
 * MOVE 拿不到 COPYUID 时，本地行先搬到目标文件夹（负数合成 UID），同时记一条
 * pending_move；对账在目标看到同一 RFC Message-ID 时回填真实 UID，源箱还能看到
 * 它（移动实际失败）则搬回去。正文、附件缓存与已读态全程保留。
 */

export interface PendingMove {
  messageId: string
  fromFolderId: string
  toFolderId: string
  rfcMessageId: string | null
  oldUid: number
  createdAt: number
  attempts: number
}

export function upsertPendingMove(row: {
  messageId: string
  fromFolderId: string
  toFolderId: string
  rfcMessageId: string | null
  oldUid: number
  now?: number
}): void {
  run(
    `INSERT INTO pending_move
       (message_id, from_folder_id, to_folder_id, rfc_message_id, old_uid, created_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(message_id) DO UPDATE SET
       from_folder_id = excluded.from_folder_id,
       to_folder_id = excluded.to_folder_id,
       rfc_message_id = excluded.rfc_message_id,
       old_uid = excluded.old_uid,
       created_at = excluded.created_at,
       attempts = 0`,
    row.messageId,
    row.fromFolderId,
    row.toFolderId,
    row.rfcMessageId,
    row.oldUid,
    row.now ?? Date.now()
  )
}

export function deletePendingMove(messageId: string): void {
  run("DELETE FROM pending_move WHERE message_id = ?", messageId)
}

export function pendingMoveForMessage(messageId: string): PendingMove | null {
  const row = get<{
    message_id: string
    from_folder_id: string
    to_folder_id: string
    rfc_message_id: string | null
    old_uid: number
    created_at: number
    attempts: number
  }>("SELECT * FROM pending_move WHERE message_id = ?", messageId)
  return row ? toPending(row) : null
}

/** 目标文件夹里等待认领的移动（对账看到目标 arrival 时用）。 */
export function pendingMovesForTarget(folderId: string): PendingMove[] {
  return all<{
    message_id: string
    from_folder_id: string
    to_folder_id: string
    rfc_message_id: string | null
    old_uid: number
    created_at: number
    attempts: number
  }>("SELECT * FROM pending_move WHERE to_folder_id = ?", folderId).map(toPending)
}

/** 源文件夹里等待回滚的移动（移动失败时服务器仍能看到它）。 */
export function pendingMovesForSource(folderId: string): PendingMove[] {
  return all<{
    message_id: string
    from_folder_id: string
    to_folder_id: string
    rfc_message_id: string | null
    old_uid: number
    created_at: number
    attempts: number
  }>("SELECT * FROM pending_move WHERE from_folder_id = ?", folderId).map(toPending)
}

export function countPendingMoves(): number {
  const row = get<{ c: number }>("SELECT COUNT(*) AS c FROM pending_move")
  return Number(row?.c ?? 0)
}

/** 「同步状态」面板按账户统计：pending 行已在本地搬到目标箱，跟着 message→folder 归属。 */
export function countPendingMovesForAccount(accountId: string): number {
  const row = get<{ c: number }>(
    `SELECT COUNT(*) AS c
     FROM pending_move p
     JOIN message m ON m.id = p.message_id
     JOIN folder f ON f.id = m.folder_id
     WHERE f.account_id = ?`,
    accountId
  )
  return Number(row?.c ?? 0)
}

/** 对账每轮给未认领的 pending 记一次尝试数，便于诊断「一直没认领」。 */
export function bumpPendingMoves(folderId: string): void {
  run("UPDATE pending_move SET attempts = attempts + 1 WHERE to_folder_id = ? OR from_folder_id = ?", folderId, folderId)
}

function toPending(row: {
  message_id: string
  from_folder_id: string
  to_folder_id: string
  rfc_message_id: string | null
  old_uid: number
  created_at: number
  attempts: number
}): PendingMove {
  return {
    messageId: row.message_id,
    fromFolderId: row.from_folder_id,
    toFolderId: row.to_folder_id,
    rfcMessageId: row.rfc_message_id,
    oldUid: row.old_uid,
    createdAt: row.created_at,
    attempts: row.attempts
  }
}
