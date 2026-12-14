import type { FirstSyncPhase, FirstSyncSnapshot } from "@shared/types"
import { get, run } from "./index"

/**
 * 首次同步的阶段进度（迁移 v22）。只服务「初次连接」：
 * 账户创建时写一行 `connecting`，每完成一个阶段推进；进程退出/断网后从已完成的阶段续跑。
 * `ready` 之后普通增量走现有同步状态机，这张表只留作历史。
 */
interface FirstSyncRow {
  account_id: string
  phase: FirstSyncPhase
  folders_total: number
  folders_done: number
  messages_fetched: number
  scope_days: number | null
  started_at: number
  updated_at: number
  completed_at: number | null
  error: string | null
  paused: number
}

const toSnapshot = (row: FirstSyncRow): FirstSyncSnapshot => ({
  accountId: row.account_id,
  phase: row.phase,
  foldersTotal: row.folders_total,
  foldersDone: row.folders_done,
  messagesFetched: row.messages_fetched,
  scopeDays: row.scope_days ?? null,
  startedAt: row.started_at,
  updatedAt: row.updated_at,
  completedAt: row.completed_at ?? null,
  error: row.error ?? null,
  paused: row.paused !== 0
})

export function getFirstSync(accountId: string): FirstSyncSnapshot | null {
  const row = get<FirstSyncRow>("SELECT * FROM first_sync WHERE account_id = ?", accountId)
  return row ? toSnapshot(row) : null
}

/** 账户创建时调用：同一账户重复创建时保持原进度不覆盖。 */
export function initFirstSync(accountId: string, scopeDays: number | null): void {
  const now = Date.now()
  run(
    `INSERT INTO first_sync (account_id, phase, scope_days, started_at, updated_at)
     VALUES (?, 'connecting', ?, ?, ?)
     ON CONFLICT(account_id) DO NOTHING`,
    accountId,
    scopeDays,
    now,
    now
  )
}

/** 推进阶段；未传的字段保持原值。 */
export function updateFirstSync(
  accountId: string,
  patch: Partial<{
    phase: FirstSyncPhase
    foldersTotal: number
    foldersDone: number
    messagesFetched: number
    error: string | null
    completedAt: number | null
    paused: boolean
  }>
): void {
  const sets: string[] = []
  const args: (string | number | null)[] = []
  if (patch.phase !== undefined) {
    sets.push("phase = ?")
    args.push(patch.phase)
  }
  if (patch.foldersTotal !== undefined) {
    sets.push("folders_total = ?")
    args.push(patch.foldersTotal)
  }
  if (patch.foldersDone !== undefined) {
    sets.push("folders_done = ?")
    args.push(patch.foldersDone)
  }
  if (patch.messagesFetched !== undefined) {
    sets.push("messages_fetched = ?")
    args.push(patch.messagesFetched)
  }
  if (patch.error !== undefined) {
    sets.push("error = ?")
    args.push(patch.error)
  }
  if (patch.completedAt !== undefined) {
    sets.push("completed_at = ?")
    args.push(patch.completedAt)
  }
  if (patch.paused !== undefined) {
    sets.push("paused = ?")
    args.push(patch.paused ? 1 : 0)
  }
  sets.push("updated_at = ?")
  args.push(Date.now())
  run(`UPDATE first_sync SET ${sets.join(", ")} WHERE account_id = ?`, ...args, accountId)
}

/** 累计本次首轮已落库的头部封数（跨进程保留）。 */
export function addFirstSyncMessages(accountId: string, added: number): void {
  if (added <= 0) return
  run(
    "UPDATE first_sync SET messages_fetched = messages_fetched + ?, updated_at = ? WHERE account_id = ?",
    added,
    Date.now(),
    accountId
  )
}
