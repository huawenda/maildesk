import type { MessageSummary, SearchOptions } from "@shared/types"
import { all } from "./index"
import { SUMMARY_COLUMNS, toSummary, type MessageSummaryRow } from "./message-rows"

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
