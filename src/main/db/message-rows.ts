import type { Address, Attachment, MessageSummary } from "@shared/types"

export interface MessageRow {
  rowid?: number
  id: string
  folder_id: string
  uid: number
  message_id: string | null
  subject: string | null
  from_name: string | null
  from_addr: string | null
  to_json: string | null
  cc_json: string | null
  sent_at: number | null
  size: number | null
  is_read: number
  is_flagged: number
  has_html: number
  has_attachments: number
  snippet: string | null
  body_text: string | null
  body_html: string | null
  archived_at: number | null
}

export interface AttachmentRow {
  id: string
  message_id: string
  filename: string | null
  mime: string | null
  size: number | null
  content_id: string | null
  local_path: string | null
  part: string | null
  cached_at: number | null
}

export const parseAddresses = (json: string | null): Address[] => {
  if (!json) return []
  try {
    const value = JSON.parse(json) as unknown
    if (!Array.isArray(value)) return []
    return value.filter((item): item is Address => typeof item === "object" && item !== null && "address" in item)
  } catch {
    return []
  }
}

/** 列表 / 搜索只要摘要列：`SELECT *` 会把 body_html（上限 24MB）也读出来，切文件夹会明显变慢 */
export type MessageSummaryRow = Pick<
  MessageRow,
  | "id"
  | "folder_id"
  | "uid"
  | "message_id"
  | "subject"
  | "from_name"
  | "from_addr"
  | "to_json"
  | "cc_json"
  | "sent_at"
  | "size"
  | "is_read"
  | "is_flagged"
  | "has_html"
  | "has_attachments"
  | "snippet"
  | "archived_at"
>
export const SUMMARY_COLUMNS =
  "m.id, m.folder_id, m.uid, m.message_id, m.subject, m.from_name, m.from_addr, m.to_json, m.cc_json, " +
  "m.sent_at, m.size, m.is_read, m.is_flagged, m.has_html, m.has_attachments, m.snippet, m.archived_at"

export const toSummary = (row: MessageSummaryRow): MessageSummary => ({
  id: row.id,
  folderId: row.folder_id,
  uid: row.uid,
  messageId: row.message_id,
  subject: row.subject,
  fromName: row.from_name,
  fromAddr: row.from_addr,
  to: parseAddresses(row.to_json),
  cc: parseAddresses(row.cc_json),
  sentAt: row.sent_at,
  size: row.size,
  isRead: row.is_read === 1,
  isFlagged: row.is_flagged === 1,
  hasHtml: row.has_html === 1,
  hasAttachments: row.has_attachments === 1,
  snippet: row.snippet,
  archivedAt: row.archived_at ?? null
})

export const toAttachment = (row: AttachmentRow): Attachment => ({
  id: row.id,
  messageId: row.message_id,
  filename: row.filename,
  mime: row.mime,
  size: row.size,
  contentId: row.content_id,
  localPath: row.local_path,
  cachedAt: row.cached_at,
  part: row.part
})
