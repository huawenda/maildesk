import { get, run } from "./index"

/**
 * 新邮件自动预取附件的待办队列（按账户存 `setting` 表，JSON 数组）。
 *
 * 为什么持久化：用户核心场景是「外出前发大附件、公司电脑常开 MailDesk 提前预下载」，
 * 下载可能持续几十分钟；进程重启/更新/崩溃后必须能续跑，失败或 worker 不可用时也要能重试。
 * 只有「新邮件到达」会入队，历史同步/回溯的邮件永不入队（首次同步期间也不下载，ready 后才 drain）。
 */
export interface PrefetchQueueEntry {
  messageId: string
  addedAt: number
  /** 已失败的整封预取次数（用于退避） */
  attempts: number
  /** 下次可重试的时间戳；skipped 的条目用 Infinity 表示只在设置变化后重试 */
  nextAttemptAt: number
  /** 因单个附件超过大小上限被跳过：等用户调整上限/重新开启预取后再试 */
  skipped: boolean
  /** 用户手动删除过本地副本的附件 id：后续自动预取不再重新下载它们（其他附件照常预取） */
  skipAttachmentIds?: string[]
}

const keyOf = (accountId: string): string => `attachmentPrefetch:${accountId}`

export function loadPrefetchQueue(accountId: string): PrefetchQueueEntry[] {
  const row = get<{ value: string }>("SELECT value FROM setting WHERE key = ?", keyOf(accountId))
  if (!row) return []
  try {
    const parsed: unknown = JSON.parse(row.value)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (item): item is PrefetchQueueEntry =>
        typeof item === "object" &&
        item !== null &&
        typeof (item as PrefetchQueueEntry).messageId === "string"
    )
  } catch {
    return []
  }
}

export function savePrefetchQueue(accountId: string, entries: PrefetchQueueEntry[]): void {
  const key = keyOf(accountId)
  if (entries.length === 0) {
    run("DELETE FROM setting WHERE key = ?", key)
    return
  }
  run(
    "INSERT INTO setting (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    key,
    JSON.stringify(entries)
  )
}
