export type MockFolderIcon =
  | "inbox"
  | "drafts"
  | "sent"
  | "junk"
  | "trash"
  | "archive"
  | "folder"

export interface MockFolder {
  id: string
  label: string
  icon: MockFolderIcon
  depth: number
  /** 不可选的容器行（如「其他文件夹」） */
  container?: boolean
  count?: number
  account: "server" | "local"
}

export interface MockAttachment {
  id: string
  name: string
  size: string
  kind: "pdf" | "image" | "file"
}

export type MockAttachmentRowKind = "pdf" | "image" | "sheet" | "doc" | "archive" | "file"

export type MockAttachmentStatus = "cached" | "missing" | "downloading"

/** 附件管理页的行；与阅读器里的 MockAttachment 分开，避免把展示字段混在一起。 */
export interface MockAttachmentRecord {
  id: string
  messageId: string
  name: string
  size: string
  kind: MockAttachmentRowKind
  subject: string
  from: string
  folderLabel: string
  time: string
  status: MockAttachmentStatus
  progress?: number
}

export interface MockMessage {
  id: string
  folderId: string
  from: string
  address: string
  subject: string
  snippet: string
  /** 展示用时间文本；M0 不接真实时间格式 */
  time: string
  /** 排序 / 日期分组用的 ISO 时间 */
  sentAt: string
  size: string
  unread: boolean
  starred: boolean
  attachments: MockAttachment[]
  /** 假正文；M3 用 iframe 渲染 */
  bodyHtml?: string
}
