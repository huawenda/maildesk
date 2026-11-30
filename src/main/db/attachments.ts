import type { AttachmentListItem, AttachmentListQuery } from "@shared/types"
import { all, get, run } from "./index"

/**
 * 附件管理页的查询层：只读摘要字段（不 JOIN 正文），按启用文件夹与账户汇总。
 * 缓存文件是否存在由 `cached_at` 标记 + 列表时的 fs 校验共同决定（见 sync/manager.ts）。
 */
interface AttachmentRow {
  id: string
  message_id: string
  filename: string | null
  mime: string | null
  size: number | null
  local_path: string | null
  cached_at: number | null
  subject: string | null
  from_name: string | null
  from_addr: string | null
  sent_at: number | null
  folder_id: string
  folder_name: string
  folder_role: string | null
  account_id: string
  account_email: string
}

const COLUMNS = `a.id, a.message_id, a.filename, a.mime, a.size, a.local_path, a.cached_at,
  m.subject, m.from_name, m.from_addr, m.sent_at,
  f.id AS folder_id, f.name AS folder_name, f.role AS folder_role,
  acc.id AS account_id, acc.email AS account_email`

const JOINS = `FROM attachment a
  JOIN message m ON m.id = a.message_id
  JOIN folder f ON f.id = m.folder_id
  JOIN account acc ON acc.id = f.account_id`

const SORT_COLUMNS: Record<NonNullable<AttachmentListQuery["sort"]>, string> = {
  time: "COALESCE(m.sent_at, 0)",
  size: "COALESCE(a.size, 0)",
  name: "LOWER(COALESCE(a.filename, ''))"
}

/** LIKE 的 % _ \ 要转义，附件名里的「50%」不能当通配符。 */
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&")
}

function buildWhere(query: AttachmentListQuery): { sql: string; params: (string | number)[] } {
  const filters = ["f.enabled = 1"]
  const params: (string | number)[] = []

  const q = query.q?.trim()
  if (q) {
    const like = "%" + escapeLike(q) + "%"
    filters.push(
      "(a.filename LIKE ? ESCAPE '\\' OR m.subject LIKE ? ESCAPE '\\' " +
        "OR m.from_name LIKE ? ESCAPE '\\' OR m.from_addr LIKE ? ESCAPE '\\')"
    )
    params.push(like, like, like, like)
  }

  if (query.status === "downloaded") {
    filters.push("(a.cached_at IS NOT NULL OR a.local_path IS NOT NULL)")
  } else if (query.status === "missing") {
    filters.push("a.cached_at IS NULL AND a.local_path IS NULL")
  }

  if (query.accountId) {
    filters.push("acc.id = ?")
    params.push(query.accountId)
  }

  return { sql: filters.join(" AND "), params }
}

function toItem(row: AttachmentRow): AttachmentListItem {
  return {
    id: row.id,
    messageId: row.message_id,
    filename: row.filename,
    mime: row.mime,
    size: row.size,
    subject: row.subject,
    fromName: row.from_name,
    fromAddr: row.from_addr,
    sentAt: row.sent_at,
    folderId: row.folder_id,
    folderName: row.folder_name,
    folderRole: row.folder_role,
    accountId: row.account_id,
    accountEmail: row.account_email,
    cachedAt: row.cached_at,
    localPath: row.local_path
  }
}

/** 一页附件 + 总量；同一段 WHERE 同时给 COUNT 与列表，避免两套筛选慢慢漂掉。 */
export function listAttachments(query: AttachmentListQuery): {
  items: AttachmentListItem[]
  total: number
} {
  const where = buildWhere(query)
  const totalRow = get<{ n: number }>(
    `SELECT COUNT(*) AS n ${JOINS} WHERE ${where.sql}`,
    ...where.params
  )
  const sort = SORT_COLUMNS[query.sort ?? "time"]
  const direction = (query.direction ?? (query.sort === "name" ? "asc" : "desc")) === "asc" ? "ASC" : "DESC"
  const rows = all<AttachmentRow>(
    `SELECT ${COLUMNS} ${JOINS}
     WHERE ${where.sql}
     ORDER BY ${sort} ${direction}, a.id ASC
     LIMIT ? OFFSET ?`,
    ...where.params,
    query.limit,
    query.offset
  )
  return { items: rows.map(toItem), total: Number(totalRow?.n ?? 0) }
}

/** 下载成功（缓存落盘）后记标记；缓存命中时也补写一次。 */
export function setAttachmentCached(id: string, at: number): void {
  run("UPDATE attachment SET cached_at = ? WHERE id = ?", at, id)
}

/** 迁移 v11 之前就存在的缓存文件没有标记：启动时补扫一次（用 setting 标记只扫一次）。 */
export function attachmentsWithoutCacheFlag(): {
  id: string
  message_id: string
  filename: string | null
}[] {
  return all<{ id: string; message_id: string; filename: string | null }>(
    "SELECT id, message_id, filename FROM attachment WHERE cached_at IS NULL"
  )
}

export function isAttachmentCacheBackfilled(): boolean {
  return Boolean(get<{ value: string }>("SELECT value FROM setting WHERE key = 'attachmentCacheV1'"))
}

export function markAttachmentCacheBackfilled(): void {
  run(
    "INSERT INTO setting (key, value) VALUES ('attachmentCacheV1', 'true') ON CONFLICT(key) DO UPDATE SET value = excluded.value"
  )
}

/** LRU 清缓存 / 懒校验发现文件不在时清标记。 */
export function clearAttachmentCached(ids: string[]): void {
  for (const id of ids) {
    run("UPDATE attachment SET cached_at = NULL WHERE id = ?", id)
  }
}
