import type { AttachmentListItem, AttachmentListQuery } from "@shared/types"
import { all, get, run } from "./index"

/**
 * 附件管理页的查询层：只读摘要字段（不 JOIN 正文），按启用文件夹与账户汇总。
 * 缓存文件是否存在由 `cached_at` 标记 + 列表时的 fs 校验共同决定（见 sync/attachment-service.ts）。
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
  folder_local: number
  account_id: string
  account_email: string
  /** 1 = 可以删本地副本（服务器上还有唯一副本时不允许） */
  removable: number
}

const COLUMNS = `a.id, a.message_id, a.filename, a.mime, a.size, a.local_path, a.cached_at,
  m.subject, m.from_name, m.from_addr, m.sent_at,
  f.id AS folder_id, f.name AS folder_name, f.role AS folder_role, f.local AS folder_local,
  acc.id AS account_id, acc.email AS account_email,
  CASE WHEN f.local = 0 AND m.archived_at IS NULL THEN 1 ELSE 0 END AS removable`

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

function buildWhere(
  query: AttachmentListQuery,
  ids?: string[],
  includeStatus = true
): { sql: string; params: (string | number)[] } {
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

  if (includeStatus && query.status === "downloaded") {
    filters.push("(a.cached_at IS NOT NULL OR a.local_path IS NOT NULL)")
  } else if (includeStatus && query.status === "missing") {
    filters.push("a.cached_at IS NULL AND a.local_path IS NULL")
  }

  if (query.accountId) {
    filters.push("acc.id = ?")
    params.push(query.accountId)
  }

  if (query.folderId) {
    filters.push("f.id = ?")
    params.push(query.folderId)
  }

  // 「下载中」不落库：主进程把下载管理器里进行中的附件 id 传进来，与其余筛选取交集。
  // 集合很小（并发下载个位数），不需要分批 IN。
  if (ids) {
    filters.push(`a.id IN (${ids.map(() => "?").join(", ")})`)
    params.push(...ids)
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
    folderLocal: row.folder_local === 1,
    accountId: row.account_id,
    accountEmail: row.account_email,
    cachedAt: row.cached_at,
    localPath: row.local_path,
    removable: row.removable === 1
  }
}

/**
 * 一页附件 + 总量；同一段 WHERE 同时给 COUNT 与列表，避免两套筛选慢慢漂掉。
 * `ids` 给「下载中」筛选用：进行中的传输只在主进程内存里，库里没有对应列；
 * 传空数组表示「当前没有进行中的下载」，直接返回空页，不查库。
 */
export function listAttachments(
  query: AttachmentListQuery,
  ids?: string[]
): {
  items: AttachmentListItem[]
  total: number
} {
  if (ids && ids.length === 0) return { items: [], total: 0 }
  const where = buildWhere(query, ids)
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

/** 附件页按状态筛选前：取出带缓存/保存标记的行（忽略 status 过滤），供主进程逐个校验文件。 */
export function flaggedAttachmentRows(
  query: AttachmentListQuery,
  afterId: string,
  limit: number
): { id: string; messageId: string; filename: string | null; cachedAt: number | null; localPath: string | null }[] {
  const where = buildWhere(query, undefined, false)
  const rows = all<{
    id: string
    message_id: string
    filename: string | null
    cached_at: number | null
    local_path: string | null
  }>(
    `SELECT a.id, a.message_id, a.filename, a.cached_at, a.local_path ${JOINS}
     WHERE ${where.sql} AND (a.cached_at IS NOT NULL OR a.local_path IS NOT NULL) AND a.id > ?
     ORDER BY a.id ASC LIMIT ?`,
    ...where.params,
    afterId,
    limit
  )
  return rows.map((row) => ({
    id: row.id,
    messageId: row.message_id,
    filename: row.filename,
    cachedAt: row.cached_at,
    localPath: row.local_path
  }))
}

/** LRU 清缓存 / 懒校验发现文件不在时清标记。 */
export function clearAttachmentCached(ids: string[]): void {
  for (const id of ids) {
    run("UPDATE attachment SET cached_at = NULL WHERE id = ?", id)
  }
}

/** 懒校验发现用户另存路径失效时清掉（状态筛选口径与展示一致）。 */
export function clearAttachmentLocalPath(ids: string[]): void {
  for (const id of ids) {
    run("UPDATE attachment SET local_path = NULL WHERE id = ?", id)
  }
}

/** 删除本地副本后清标记：缓存与用户另存路径一起清，列表回到「未下载」。 */
export function clearAttachmentLocalState(id: string): void {
  run("UPDATE attachment SET cached_at = NULL, local_path = NULL WHERE id = ?", id)
}
