import type { ArchiveResult, ArchiveRule } from "@shared/types"
import { ARCHIVE_DEFAULTS } from "@shared/types"
import { get, run } from "./index"

/** 归档规则存 setting 表：`archive:<accountId>`，值是 JSON */
const keyOf = (accountId: string) => `archive:${accountId}`

const clampInt = (value: unknown, min: number, max: number, fallback: number) => {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, Math.round(parsed)))
}

export function normalizeArchiveRule(value: unknown): ArchiveRule {
  const raw = (value ?? {}) as Partial<ArchiveRule>
  return {
    enabled: raw.enabled === true,
    months: clampInt(raw.months, 1, 120, ARCHIVE_DEFAULTS.months),
    scope: raw.scope === "inbox" ? "inbox" : "all",
    batchSize: clampInt(raw.batchSize, 10, 500, ARCHIVE_DEFAULTS.batchSize),
    lastRunAt: typeof raw.lastRunAt === "number" ? raw.lastRunAt : null,
    lastResult:
      raw.lastResult && typeof raw.lastResult === "object"
        ? {
            at: Number(raw.lastResult.at) || 0,
            archived: Number(raw.lastResult.archived) || 0,
            skipped: Number(raw.lastResult.skipped) || 0,
            failed: Number(raw.lastResult.failed) || 0
          }
        : null
  }
}

export function getArchiveRule(accountId: string): ArchiveRule {
  const row = get<{ value: string }>("SELECT value FROM setting WHERE key = ?", keyOf(accountId))
  if (!row) return { ...ARCHIVE_DEFAULTS }
  try {
    return normalizeArchiveRule(JSON.parse(row.value))
  } catch {
    return { ...ARCHIVE_DEFAULTS }
  }
}

/**
 * 保存规则时保留上次运行结果：UI 只改开关/月数/范围，不该把「上次归档了多少」清空。
 * 传了 lastResult / lastRunAt 才覆盖（自动归档跑完回写用）。
 */
export function saveArchiveRule(accountId: string, patch: Partial<ArchiveRule>): ArchiveRule {
  const current = getArchiveRule(accountId)
  const next = normalizeArchiveRule({ ...current, ...patch })
  run(
    "INSERT INTO setting (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    keyOf(accountId),
    JSON.stringify(next)
  )
  return next
}

export function recordArchiveRun(accountId: string, result: ArchiveResult): ArchiveRule {
  return saveArchiveRule(accountId, { lastRunAt: result.at, lastResult: result })
}
