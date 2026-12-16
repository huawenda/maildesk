import type { SyncEvent } from "@shared/types"

/**
 * 同步事件 → 需要失效的界面缓存。
 *
 * 以前 App 用三个全局 tick（folderTick / refreshTick / unreadTick）一有事件就全量重拉；
 * 现在把「哪个文件夹的列表失效」带出来，只有当前文件夹命中时才重取列表。
 */
export interface SyncInvalidation {
  /** 文件夹树 / 文件夹计数 / 本地文件夹清单变了 */
  folders?: boolean
  /** 未读计数要重算 */
  unread?: boolean
  /** 所有文件夹的列表都可能变了（对账、归档、收件人修正、文件夹删除等） */
  allFolders?: boolean
  /** 仅这些文件夹 id 的列表失效；空字符串表示来源未知，按 allFolders 处理 */
  folderIds?: string[]
}

/** 纯映射：不依赖 React / IPC，可单测。事件不需要失效任何界面数据时返回 null。 */
export function invalidateFromEvent(event: SyncEvent): SyncInvalidation | null {
  switch (event.type) {
    case "messages": {
      const invalidation: SyncInvalidation = { folders: true }
      if (event.added > 0 || event.bodiesDone) {
        if (event.folderId) invalidation.folderIds = [event.folderId]
        else invalidation.allFolders = true
      }
      return invalidation
    }
    case "reconcile": {
      const changed = event.added + event.removed + event.moved + event.flags + (event.folders ?? 0)
      return changed > 0 ? { folders: true, unread: true, allFolders: true } : null
    }
    case "folders":
      return { folders: true, ...(event.removed > 0 ? { allFolders: true } : {}) }
    case "archive":
      return event.archived > 0 ? { folders: true, unread: true, allFolders: true } : null
    case "recipients":
      return event.updated > 0 ? { allFolders: true } : null
    default:
      return null
  }
}
