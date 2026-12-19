import { all, run, transaction } from "./index"
import { initFirstSync } from "./first-sync"

/**
 * 开发模式「重置首次同步」的数据清理（可单测，不碰 Electron / 文件系统）。
 *
 * 保留账户、凭据（credential 表）、文件夹清单/启用勾选与归档规则（`archive:<id>`）；
 * 清空该账户的本机邮件、同步游标/对账事实、首次同步记录与待推送/待预取队列，
 * 再把 first_sync 重置为 connecting，让引擎重新走完整首次同步。
 * 附件缓存目录由调用方通过 onBatch 回调清理（`dropMessageCaches`）。
 */
export async function resetAccountFirstSyncData(
  accountId: string,
  scopeDays: number | null,
  onBatch?: (messageIds: string[]) => void
): Promise<{ removedMessages: number }> {
  let removedMessages = 0
  for (;;) {
    const batch = all<{ id: string }>(
      `SELECT m.id FROM message m JOIN folder f ON f.id = m.folder_id
       WHERE f.account_id = ? LIMIT 800`,
      accountId
    )
    if (batch.length === 0) break
    const ids = batch.map((row) => row.id)
    onBatch?.(ids)
    transaction(() => {
      const placeholders = ids.map(() => "?").join(",")
      run(`DELETE FROM message WHERE id IN (${placeholders})`, ...ids)
    })
    removedMessages += ids.length
    // 每批让出事件循环：大账户清库不长时间占住主线程
    await new Promise<void>((resolve) => setImmediate(resolve))
  }

  const folderIds = all<{ id: string }>("SELECT id FROM folder WHERE account_id = ?", accountId).map(
    (row) => row.id
  )
  transaction(() => {
    if (folderIds.length > 0) {
      const placeholders = folderIds.map(() => "?").join(",")
      run(`DELETE FROM message_carry WHERE folder_id IN (${placeholders})`, ...folderIds)
      run(
        `DELETE FROM pending_move WHERE from_folder_id IN (${placeholders}) OR to_folder_id IN (${placeholders})`,
        ...folderIds,
        ...folderIds
      )
    }
    run(
      `UPDATE folder SET
         uid_validity = NULL, uid_next = NULL, last_synced_uid = 0,
         backfill_uid = NULL, total_count = 0, unread_count = 0,
         highest_modseq = NULL, server_snapshot = NULL, sync_epoch = 0,
         last_scan_kind = NULL, last_scan_at = NULL, last_error = NULL
       WHERE account_id = ?`,
      accountId
    )
    run("DELETE FROM sync_pass WHERE account_id = ?", accountId)
    run("DELETE FROM pending_flag WHERE account_id = ?", accountId)
    run("DELETE FROM setting WHERE key = ?", `attachmentPrefetch:${accountId}`)
    run("DELETE FROM first_sync WHERE account_id = ?", accountId)
  })
  initFirstSync(accountId, scopeDays)
  return { removedMessages }
}
