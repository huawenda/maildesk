import { randomUUID } from "node:crypto"
import { ipcError } from "@shared/errors"
import type { Attachment } from "@shared/types"
import { all, get, run, transaction } from "./index"

const boolean = (value: boolean) => (value ? 1 : 0)

/** 历史行还没算过 body_bytes：后台维护链分批回填，避免打开邮箱管理时全表读正文。 */
export function messagesMissingBodyBytes(
  accountId: string,
  limit: number
): { id: string; bytes: number }[] {
  return all<{ id: string; body_text: string | null; body_html: string | null }>(
    `SELECT m.id, m.body_text, m.body_html FROM message m
     JOIN folder f ON f.id = m.folder_id
     WHERE f.account_id = ? AND m.body_bytes IS NULL
       AND (m.body_html IS NOT NULL OR m.body_text IS NOT NULL)
     LIMIT ?`,
    accountId,
    limit
  ).map((row) => ({ id: row.id, bytes: bodyBytesOf(row.body_text, row.body_html) }))
}

export function setMessageBodyBytes(id: string, bytes: number): void {
  run("UPDATE message SET body_bytes = ? WHERE id = ?", bytes, id)
}

/** 正文懒加载需要知道这条邮件在哪个文件夹、UID 多少。 */
export function getMessageLocator(id: string): { folderId: string; uid: number; hasBody: boolean } {
  const row = get<{ folder_id: string; uid: number; body_text: string | null; body_html: string | null; has_html: number }>(
    "SELECT folder_id, uid, body_text, body_html, has_html FROM message WHERE id = ?",
    id
  )
  if (!row) throw ipcError("not-found", "message")
  // 声明为 HTML 却只有纯文本，说明是加 body_html 列之前缓存的老邮件，再取一次
  const missingHtml = row.has_html === 1 && row.body_html === null
  return { folderId: row.folder_id, uid: row.uid, hasBody: row.body_text !== null && !missingHtml }
}

/** 库里的正文是否完整：缺纯文本，或缺 HTML 正文（老数据只缓存了纯文本）都算缺。 */
export function needsBody(id: string): boolean {
  return !getMessageLocator(id).hasBody
}

/** 从一批 id 里挑出还没有正文的（重复同步时不要覆盖已有正文与附件本地路径）。 */
export function idsNeedingBody(ids: string[]): Set<string> {
  if (ids.length === 0) return new Set()
  const placeholders = ids.map(() => "?").join(",")
  const rows = all<{ id: string }>(
    `SELECT id FROM message
     WHERE id IN (${placeholders}) AND (body_text IS NULL OR (has_html = 1 AND body_html IS NULL))`,
    ...ids
  )
  return new Set(rows.map((row) => row.id))
}

/** 摘要缺失但正文已在库里（老数据）：本地就能补，不必再联网。 */
export function messagesMissingSnippet(
  limit: number
): { id: string; bodyText: string | null; bodyHtml: string | null }[] {
  return all<{ id: string; body_text: string | null; body_html: string | null }>(
    `SELECT id, body_text, body_html FROM message
     WHERE (snippet IS NULL OR snippet = '')
       AND body_text IS NOT NULL AND TRIM(body_text) <> ''
     LIMIT ?`,
    limit
  ).map((row) => ({ id: row.id, bodyText: row.body_text, bodyHtml: row.body_html }))
}

export function setSnippet(id: string, snippet: string): void {
  run("UPDATE message SET snippet = ? WHERE id = ?", snippet, id)
}

/**
 * 一次同步开始时先数一下本账户有多少封缺正文，给进度条用。
 * 必须按账户取：多账户同时 bootstrap 时，拿全库计数会让两个引擎抢同一批行、
 * 甚至用 A 的连接去开 B 的文件夹（INBOX 这类路径两边都存在，会写错正文）。
 */
export function countMessagesNeedingBody(accountId: string, days = 0): number {
  const cutoff = days > 0 ? Date.now() - days * 24 * 60 * 60 * 1000 : null
  const row = get<{ c: number }>(
    `SELECT COUNT(*) AS c FROM message m
     JOIN folder f ON f.id = m.folder_id
     WHERE f.account_id = ? AND f.enabled = 1
       AND (m.body_text IS NULL OR (m.has_html = 1 AND m.body_html IS NULL))
       ${cutoff === null ? "" : "AND (m.sent_at IS NULL OR m.sent_at >= ?)"}`,
    accountId,
    ...(cutoff === null ? [] : [cutoff])
  )
  return Number(row?.c ?? 0)
}

/**
 * 本账户还没有本地正文的邮件（含「声明有 HTML 但只缓存了纯文本」的老数据）。
 * 启动后的正文补齐按这个列表往前推，补完之后点开任何一封都不会再回服务器。
 */
export function messagesNeedingBody(
  accountId: string,
  limit: number,
  days = 0
): { id: string; folderId: string; uid: number }[] {
  const cutoff = days > 0 ? Date.now() - days * 24 * 60 * 60 * 1000 : null
  return all<{ id: string; folder_id: string; uid: number }>(
    `SELECT m.id, m.folder_id, m.uid FROM message m
     JOIN folder f ON f.id = m.folder_id
     WHERE f.account_id = ? AND f.enabled = 1
       AND (m.body_text IS NULL OR (m.has_html = 1 AND m.body_html IS NULL))
       ${cutoff === null ? "" : "AND (m.sent_at IS NULL OR m.sent_at >= ?)"}
     ORDER BY COALESCE(m.sent_at, 0) DESC LIMIT ?`,
    accountId,
    ...(cutoff === null ? [] : [cutoff]),
    limit
  ).map((row) => ({ id: row.id, folderId: row.folder_id, uid: row.uid }))
}

/** 正文实际字节数：HTML 优先，其次纯文本（与邮箱管理占用口径一致）。 */
const bodyBytesOf = (bodyText: string | null, bodyHtml: string | null): number =>
  Buffer.byteLength(bodyHtml ?? bodyText ?? "", "utf8")

/** 写入正文与附件元数据；snippet 只在传入时覆盖（选填：同步预下载时顺手补摘要）。 */
export function setMessageBody(
  id: string,
  bodyText: string,
  bodyHtml: string | null,
  hasHtml: boolean,
  attachments: Attachment[] = [],
  snippet?: string | null
): void {
  transaction(() => {
    run(
      "UPDATE message SET body_text = ?, body_html = ?, body_bytes = ?, has_html = ?, has_attachments = ?, snippet = COALESCE(?, snippet) WHERE id = ?",
      bodyText,
      bodyHtml,
      bodyBytesOf(bodyText, bodyHtml),
      boolean(hasHtml),
      boolean(attachments.length > 0),
      snippet?.trim() ? snippet : null,
      id
    )
    // 按 part（其次文件名）复用旧附件行：保留 id（缓存目录按 id 建）、local_path 与 cached_at，
    // 避免正文重取时把已下载附件变成「未下载」并留下孤儿缓存目录（2026-12-15）。
    // 新正文没有附件时也要清掉旧行，不能把上一版的附件留在库里。
    const previous = all<{
      id: string
      filename: string | null
      part: string | null
      local_path: string | null
      cached_at: number | null
    }>("SELECT id, filename, part, local_path, cached_at FROM attachment WHERE message_id = ?", id)
    const byPart = new Map<string, (typeof previous)[number]>()
    const byName = new Map<string, (typeof previous)[number]>()
    for (const row of previous) {
      if (row.part && !byPart.has(row.part)) byPart.set(row.part, row)
      if (row.filename && !byName.has(row.filename)) byName.set(row.filename, row)
    }
    run("DELETE FROM attachment WHERE message_id = ?", id)
    const used = new Set<string>()
    for (const item of attachments) {
      const match =
        (item.part ? byPart.get(item.part) : undefined) ??
        (item.filename ? byName.get(item.filename) : undefined)
      const reusable = match && !used.has(match.id) ? match : undefined
      if (reusable) used.add(reusable.id)
      run(
        "INSERT INTO attachment (id, message_id, filename, mime, size, content_id, local_path, part, cached_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        item.id || reusable?.id || randomUUID(),
        id,
        item.filename,
        item.mime,
        item.size,
        item.contentId,
        reusable?.local_path ?? item.localPath ?? null,
        item.part,
        reusable?.cached_at ?? null
      )
    }
  })
}

/** 正文 HTML 原样读出（补内嵌图时只改这一列，不重写 attachment 表）。 */
export function getMessageBodyHtml(id: string): string | null {
  return get<{ html: string | null }>("SELECT body_html AS html FROM message WHERE id = ?", id)?.html ?? null
}

/** 只更新正文 HTML：内嵌图补齐用，避免 setMessageBody 重插附件丢掉已下载的 local_path。 */
export function setMessageHtml(id: string, html: string): void {
  run(
    "UPDATE message SET body_html = ?, body_bytes = ?, has_html = 1 WHERE id = ?",
    html,
    Buffer.byteLength(html, "utf8"),
    id
  )
}

/** 正文里还残留 cid: 引用，说明有内嵌图当初没取到；打开时尝试补一次。 */
export function hasUnresolvedInlineImages(id: string): boolean {
  return Boolean(
    get<{ hit: number }>(
      "SELECT 1 AS hit FROM message WHERE id = ? AND has_html = 1 AND body_html LIKE '%cid:%'",
      id
    )
  )
}
