import { useCallback, useState } from "react"
import type { SyncInvalidation } from "@/lib/invalidation"

export interface InvalidationState {
  /** 文件夹清单 / 计数版本号 */
  folders: number
  /** 未读计数版本号 */
  unread: number
  /** 所有文件夹列表版本号 */
  all: number
  /** 按文件夹 id 的列表版本号 */
  byFolder: Record<string, number>
}

const INITIAL: InvalidationState = { folders: 0, unread: 0, all: 0, byFolder: {} }

/**
 * 界面数据失效版本号。业务操作与同步事件都通过 `invalidate(...)` 标记需要重取的范围；
 * 各数据 hook 只订阅自己关心的版本号（当前文件夹的列表版本 = all + byFolder[folderId]）。
 */
export function useInvalidation() {
  const [state, setState] = useState<InvalidationState>(INITIAL)

  const invalidate = useCallback((inv: SyncInvalidation) => {
    setState((prev) => {
      const folders = prev.folders + (inv.folders ? 1 : 0)
      const unread = prev.unread + (inv.unread ? 1 : 0)
      const all = prev.all + (inv.allFolders ? 1 : 0)
      let byFolder = prev.byFolder
      if (inv.folderIds && inv.folderIds.length > 0) {
        byFolder = { ...prev.byFolder }
        for (const id of inv.folderIds) byFolder[id] = (byFolder[id] ?? 0) + 1
      }
      if (
        folders === prev.folders &&
        unread === prev.unread &&
        all === prev.all &&
        byFolder === prev.byFolder
      ) {
        return prev
      }
      return { folders, unread, all, byFolder }
    })
  }, [])

  const refreshFolders = useCallback(() => invalidate({ folders: true }), [invalidate])
  const refreshUnread = useCallback(() => invalidate({ unread: true }), [invalidate])
  const refreshCurrent = useCallback(() => invalidate({ allFolders: true }), [invalidate])
  const refreshAll = useCallback(
    () => invalidate({ folders: true, unread: true, allFolders: true }),
    [invalidate]
  )
  const refreshFolder = useCallback(
    (folderId: string) => invalidate({ folderIds: [folderId] }),
    [invalidate]
  )

  return { state, invalidate, refreshFolders, refreshUnread, refreshCurrent, refreshAll, refreshFolder }
}
