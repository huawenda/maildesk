import type { SyncMode, SyncPassSummary } from "@shared/types"
import { all, get, getDb, run } from "./index"

/**
 * 同步事实的持久化读写（迁移 v18）。
 *
 * 这里只做 SQL 与类型转换，不参与同步决策：
 * - `folder.server_snapshot`：上次真正扫描成功时的 `messages:unseen:uidNext` 快照，
 *   重启后装回 `lastReconcileStatus`，避免首轮深度扫描；
 * - `pending_flag`：本地已读/未读待推送队列，重启后继续推；
 * - `sync_pass`：每轮同步的只读摘要，供「同步状态」与排障使用。
 */

export interface PendingFlagRow {
  folderId: string
  uid: number
  seen: boolean
  baseModseq: string | null
}

export interface SyncPassStart {
  accountId: string
  folderId: string
  kind: "bootstrap" | "delta" | "reconcile" | "backfill" | "archive" | "empty"
  mode: SyncMode
}

const SYNC_MODES: SyncMode[] = ["full", "condstore", "qresync", "reset", "noop"]

export function isSyncMode(value: unknown): value is SyncMode {
  return typeof value === "string" && (SYNC_MODES as string[]).includes(value)
}

export interface SyncPassRow {
  id: number
  accountId: string
  folderId: string
  kind: string
  mode: string
  startedAt: number
  finishedAt: number | null
  result: string | null
  error: string | null
}

/** 持久化的服务端快照：只返回真正扫过的文件夹。 */
export function loadFolderServerSnapshots(accountId: string): Map<string, string> {
  const rows = all<{ id: string; server_snapshot: string }>(
    "SELECT id, server_snapshot FROM folder WHERE account_id = ? AND server_snapshot IS NOT NULL",
    accountId
  )
  return new Map(rows.map((row) => [row.id, row.server_snapshot]))
}

export function saveFolderServerSnapshot(folderId: string, snapshot: string | null): void {
  run("UPDATE folder SET server_snapshot = ? WHERE id = ?", snapshot, folderId)
}

/** UIDVALIDITY 变化时清掉属于旧 UID 体系的同步事实；epoch 递增，旧行自然过期。 */
export function resetFolderSyncFacts(folderId: string): void {
  run(
    `UPDATE folder
     SET highest_modseq = NULL,
         sync_epoch = sync_epoch + 1,
         server_snapshot = NULL
     WHERE id = ?`,
    folderId
  )
}

export function setFolderScan(folderId: string, kind: string, at = Date.now()): void {
  run("UPDATE folder SET last_scan_kind = ?, last_scan_at = ? WHERE id = ?", kind, at, folderId)
}

/** 同步成功后写入本次 SELECT 的 HIGHESTMODSEQ（十进制字符串，避免 Number 精度丢失）。 */
export function setFolderHighestModseq(folderId: string, modseq: string | null): void {
  run("UPDATE folder SET highest_modseq = ? WHERE id = ?", modseq, folderId)
}

export function setFolderLastError(folderId: string, error: string | null): void {
  run("UPDATE folder SET last_error = ? WHERE id = ?", error, folderId)
}

/**
 * 文件夹扫描成功后清掉普通错误，但保留 `guard:*`：
 * 删除守卫由对账产生，下一轮文件夹扫描（每 60s）不能把它擦掉，
 * 否则面板上的「已拦截删除」最多只活一分钟。守卫错误由下一次健康对账清除。
 */
export function clearFolderSyncError(folderId: string): void {
  run(
    "UPDATE folder SET last_error = NULL WHERE id = ? AND (last_error IS NULL OR last_error NOT LIKE 'guard:%')",
    folderId
  )
}

/** 对账确认服务器列表健康后清掉守卫错误（只清 `guard:*`，不动普通同步错误）。 */
export function clearFolderGuardError(folderId: string): void {
  run("UPDATE folder SET last_error = NULL WHERE id = ? AND last_error LIKE 'guard:%'", folderId)
}

/** 读一个文件夹的同步事实；供后续 QRESYNC 规划器使用。 */
export function getFolderSyncFacts(folderId: string): {
  uidValidity: number | null
  uidNext: number | null
  highestModseq: string | null
  lastSyncedUid: number
  backfillUid: number | null
  syncEpoch: number
  serverSnapshot: string | null
} | null {
  const row = get<{
    uid_validity: number | null
    uid_next: number | null
    highest_modseq: string | null
    last_synced_uid: number
    backfill_uid: number | null
    sync_epoch: number
    server_snapshot: string | null
  }>(
    `SELECT uid_validity, uid_next, highest_modseq, last_synced_uid, backfill_uid,
            sync_epoch, server_snapshot
     FROM folder WHERE id = ?`,
    folderId
  )
  if (!row) return null
  return {
    uidValidity: row.uid_validity,
    uidNext: row.uid_next,
    highestModseq: row.highest_modseq,
    lastSyncedUid: row.last_synced_uid,
    backfillUid: row.backfill_uid,
    syncEpoch: row.sync_epoch,
    serverSnapshot: row.server_snapshot
  }
}

/** 「同步状态」面板要展示的文件夹级事实（一次查完，避免每个文件夹单独查库）。 */
export interface FolderSyncState {
  mode: SyncMode | null
  lastScanAt: number | null
  lastError: string | null
  highestModseq: string | null
  /** UIDVALIDITY 重建次数；面板用来确认「这箱什么时候重建过」 */
  syncEpoch: number
}

export function folderSyncStates(accountId: string): Map<string, FolderSyncState> {
  const rows = all<{
    id: string
    last_scan_kind: string | null
    last_scan_at: number | null
    last_error: string | null
    highest_modseq: string | null
    sync_epoch: number
  }>(
    "SELECT id, last_scan_kind, last_scan_at, last_error, highest_modseq, sync_epoch FROM folder WHERE account_id = ?",
    accountId
  )
  const map = new Map<string, FolderSyncState>()
  for (const row of rows) {
    map.set(row.id, {
      mode: isSyncMode(row.last_scan_kind) ? row.last_scan_kind : null,
      lastScanAt: row.last_scan_at,
      lastError: row.last_error,
      highestModseq: row.highest_modseq,
      syncEpoch: row.sync_epoch
    })
  }
  return map
}

// ---------------------------------------------------------------------------
// pending_flag
// ---------------------------------------------------------------------------

export function loadPendingFlags(accountId: string): PendingFlagRow[] {
  return all<{ folder_id: string; uid: number; seen: number; base_modseq: string | null }>(
    "SELECT folder_id, uid, seen, base_modseq FROM pending_flag WHERE account_id = ? ORDER BY created_at ASC",
    accountId
  ).map((row) => ({
    folderId: row.folder_id,
    uid: row.uid,
    seen: row.seen !== 0,
    baseModseq: row.base_modseq
  }))
}

export function upsertPendingFlag(
  accountId: string,
  folderId: string,
  uid: number,
  seen: boolean,
  baseModseq: string | null = null
): void {
  run(
    `INSERT INTO pending_flag (account_id, folder_id, uid, seen, base_modseq, created_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(folder_id, uid) DO UPDATE SET
       seen = excluded.seen,
       base_modseq = excluded.base_modseq,
       created_at = excluded.created_at`,
    accountId,
    folderId,
    uid,
    seen ? 1 : 0,
    baseModseq,
    Date.now()
  )
}

export function deletePendingFlag(folderId: string, uid: number): void {
  run("DELETE FROM pending_flag WHERE folder_id = ? AND uid = ?", folderId, uid)
}

export function deletePendingFlags(folderId: string, uids: number[]): void {
  if (uids.length === 0) return
  const placeholders = uids.map(() => "?").join(",")
  run(`DELETE FROM pending_flag WHERE folder_id = ? AND uid IN (${placeholders})`, folderId, ...uids)
}

/** 清空文件夹后整箱丢弃待推送：UID 已经不存在，逐条补推没有意义。 */
export function deletePendingFlagsForFolder(folderId: string): void {
  run("DELETE FROM pending_flag WHERE folder_id = ?", folderId)
}

export function countPendingFlags(accountId: string): number {
  const row = get<{ c: number }>("SELECT COUNT(*) AS c FROM pending_flag WHERE account_id = ?", accountId)
  return Number(row?.c ?? 0)
}

export function clearAccountPendingFlags(accountId: string): void {
  run("DELETE FROM pending_flag WHERE account_id = ?", accountId)
}

// ---------------------------------------------------------------------------
// sync_pass
// ---------------------------------------------------------------------------

let pruneCounter = 0

export function startSyncPass(pass: SyncPassStart): number {
  const result = getDb()
    .prepare(
      `INSERT INTO sync_pass (account_id, folder_id, kind, mode, started_at)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(pass.accountId, pass.folderId, pass.kind, pass.mode, Date.now())
  return Number(result.lastInsertRowid)
}

export function finishSyncPass(id: number, result: unknown, error?: string | null): void {
  const text = result === undefined ? null : JSON.stringify(result)
  run("UPDATE sync_pass SET finished_at = ?, result = ?, error = ? WHERE id = ?", Date.now(), text, error ?? null, id)
  pruneCounter += 1
  // 只是诊断数据：每 200 条清一次，避免每轮同步都扫一遍表
  if (pruneCounter % 200 === 0) pruneSyncPasses()
}

/** 每个账户保留最近 300 条；更老的直接删。 */
export function pruneSyncPasses(keepPerAccount = 300): void {
  run(
    `DELETE FROM sync_pass
     WHERE id NOT IN (
       SELECT id FROM (
         SELECT id, account_id,
                ROW_NUMBER() OVER (PARTITION BY account_id ORDER BY started_at DESC, id DESC) AS rn
         FROM sync_pass
       ) WHERE rn <= ?
     )`,
    keepPerAccount
  )
}

export function recentSyncPasses(accountId: string, limit = 20): SyncPassRow[] {
  return all<{
    id: number
    account_id: string
    folder_id: string
    kind: string
    mode: string
    started_at: number
    finished_at: number | null
    result: string | null
    error: string | null
  }>(
    `SELECT id, account_id, folder_id, kind, mode, started_at, finished_at, result, error
     FROM sync_pass WHERE account_id = ? ORDER BY started_at DESC, id DESC LIMIT ?`,
    accountId,
    limit
  ).map((row) => ({
    id: row.id,
    accountId: row.account_id,
    folderId: row.folder_id,
    kind: row.kind,
    mode: row.mode,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    result: row.result,
    error: row.error
  }))
}

/** 进程重启时把上一进程没来得及收尾的 pass 标成中断，避免面板永远显示「进行中」。 */
export function abandonIncompletePasses(accountId: string): number {
  const row = get<{ c: number }>(
    "SELECT COUNT(*) AS c FROM sync_pass WHERE account_id = ? AND finished_at IS NULL",
    accountId
  )
  const count = Number(row?.c ?? 0)
  if (count === 0) return 0
  // finished_at 用 started_at：中断的时长未知，不能拿「现在」算出几小时的假耗时
  run(
    `UPDATE sync_pass
     SET finished_at = started_at, error = COALESCE(error, 'interrupted')
     WHERE account_id = ? AND finished_at IS NULL`,
    accountId
  )
  return count
}

/** 面板口径的扫描摘要：解析 `result` JSON，把新增/取头数摊平成一列。 */
export function recentSyncPassSummaries(accountId: string, limit = 12): SyncPassSummary[] {
  // 轮询每 60s 产生一条 noop，只取最近 N 条的话，UID 重建/对账这类关键记录几分钟就会被刷掉。
  // 先取更宽的窗口，优先保留非 noop，再用 noop 补满，最后恢复时间倒序。
  const rows = recentSyncPasses(accountId, Math.max(limit * 4, 48))
  const mapped = rows.map((row) => toPassSummary(row))
  const interesting = mapped.filter((pass) => pass.mode !== "noop")
  const noop = mapped.filter((pass) => pass.mode === "noop")
  const selected = interesting.slice(0, limit)
  const fill = limit - selected.length
  if (fill > 0) selected.push(...noop.slice(0, fill))
  selected.sort((a, b) => b.startedAt - a.startedAt || b.id - a.id)
  return selected
}

function toPassSummary(row: SyncPassRow): SyncPassSummary {
  let added: number | null = null
  let fetched: number | null = null
  if (row.result) {
    try {
      const parsed = JSON.parse(row.result) as { added?: unknown; fetched?: unknown }
      added = typeof parsed.added === "number" ? parsed.added : null
      fetched = typeof parsed.fetched === "number" ? parsed.fetched : null
    } catch {
      // 诊断数据损坏不影响面板：按没有明细处理
    }
  }
  return {
    id: row.id,
    folderId: row.folderId,
    kind: row.kind,
    mode: isSyncMode(row.mode) ? row.mode : null,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    durationMs: row.finishedAt === null ? null : Math.max(0, row.finishedAt - row.startedAt),
    added,
    fetched,
    error: row.error
  }
}
