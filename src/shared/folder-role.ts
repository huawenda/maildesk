import type { FolderRole } from "./types"

/**
 * IMAP `LIST` 的 special-use 标记 → 应用内的系统角色。
 * 同步刷新与「添加账户」的保存前发现必须用同一套映射，否则两处对「已发送」的判断会不一致。
 */
export function folderRoleOf(specialUse?: string | null): FolderRole {
  switch (specialUse) {
    case "\\Inbox":
      return "inbox"
    case "\\Sent":
      return "sent"
    case "\\Drafts":
      return "drafts"
    case "\\Trash":
      return "trash"
    case "\\Junk":
      return "junk"
    // \Archive / \All 不映射成系统「归档」：用户的存档目录要留在自建目录树里
    default:
      return null
  }
}
