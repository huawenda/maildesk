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

export interface MockMessage {
  id: string
  folderId: string
  from: string
  address: string
  subject: string
  snippet: string
  /** 展示用时间文本；M0 不接真实时间格式 */
  time: string
  size: string
  unread: boolean
  starred: boolean
  attachments: MockAttachment[]
  /** 假正文；M3 用 iframe 渲染 */
  bodyHtml?: string
}
