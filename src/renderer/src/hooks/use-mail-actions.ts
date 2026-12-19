import { useCallback, useRef, useState } from "react"
import type { Folder } from "@shared/types"
import type { EmptyFolderTarget } from "@/components/EmptyFolderDialog"
import type { PurgeTarget } from "@/components/PurgeDialog"
import type { useSearch } from "@/hooks/use-search"
import type { useDocumentTabs } from "@/hooks/use-document-tabs"
import type { MailDataSource } from "@/lib/data-source"
import type { SyncInvalidation } from "@/lib/invalidation"
import { describeIpcError } from "@/lib/ipc"
import type { NavFolder } from "@/lib/live"
import type { Message } from "@/lib/message"
import { reportError } from "@/lib/report-error"

type Notice = (message: string, tone?: "neutral" | "error") => void

export interface MailActionsContext {
  dataSource: MailDataSource
  showNotice: Notice
  invalidate: (inv: SyncInvalidation) => void
  refreshFolders: () => void
  refreshUnread: () => void
  refreshAll: () => void
  itemsRef: React.RefObject<Message[]>
  setItems: React.Dispatch<React.SetStateAction<Message[]>>
  setUnreadCounts: React.Dispatch<React.SetStateAction<Record<string, number>>>
  dropFolderCache: (accountId: string | null, folderId: string) => void
  search: ReturnType<typeof useSearch>
  baseMessages: Message[]
  selectedId: string | null
  selectedIds: string[]
  setSelectedId: React.Dispatch<React.SetStateAction<string | null>>
  setSelectedIds: React.Dispatch<React.SetStateAction<string[]>>
  activeAccountId: string | null
  folderId: string
  liveFolders: Folder[]
  localFolders: Folder[]
  navList: NavFolder[]
  inboxFolderId: string | undefined
  inTrash: boolean
  tabs: ReturnType<typeof useDocumentTabs>
}

/**
 * 邮件与文件夹操作：乐观更新 + 按结果失效界面数据。
 * 所有写操作都走数据源，演示/实时的差异收口在 data-source.ts。
 */
export function useMailActions(ctx: MailActionsContext) {
  const {
    dataSource,
    showNotice,
    invalidate,
    refreshFolders,
    refreshUnread,
    refreshAll,
    itemsRef,
    setItems,
    setUnreadCounts,
    dropFolderCache,
    search,
    baseMessages,
    selectedId,
    selectedIds,
    setSelectedId,
    setSelectedIds,
    activeAccountId,
    folderId,
    liveFolders,
    localFolders,
    navList,
    inboxFolderId,
    inTrash,
    tabs
  } = ctx

  const [emptyTarget, setEmptyTarget] = useState<EmptyFolderTarget | null>(null)
  const [emptying, setEmptying] = useState(false)
  // 永久删除确认：ids = null 表示清空整个回收站；有 ids 表示永久删除某个分组
  const [purgeTarget, setPurgeTarget] = useState<(PurgeTarget & { ids: string[] | null }) | null>(null)
  const [purging, setPurging] = useState(false)
  const [transfer, setTransfer] = useState<{ mode: "move" | "copy"; ids: string[] } | null>(null)

  const autoReadRef = useRef<string | null>(null)
  const autoReadTimer = useRef<number | null>(null)

  /**
   * 搜索结果被删除 / 移走后的收尾（2026-12-19）：
   * 本地剔除并扣减总数；还有剩余就重新查库补齐（含 200 条之后的下一页），全部删光则退出搜索回到原文件夹。
   * 主进程全局搜索排除「已删除」，所以刚移入回收站的邮件不会被重新查回来。
   */
  const finishSearchRemoval = useCallback(
    (ids: string[]) => {
      if (!search.active) return
      const { removed, remaining } = search.removeResults(ids)
      if (removed === 0) return
      if (remaining === 0) search.clear()
      else search.reload()
    },
    [search.active, search.removeResults, search.clear, search.reload]
  )

  const markRead = useCallback(
    (id: string, read = true) => {
      if (!read && autoReadTimer.current) {
        window.clearTimeout(autoReadTimer.current)
        autoReadTimer.current = null
      }
      const target = itemsRef.current.find((message) => message.id === id)
      if (target && target.unread === read) {
        // 乐观更新角标，随后用未读失效让库里的真实值覆盖
        setUnreadCounts((current) => ({
          ...current,
          [target.folderId]: Math.max(0, (current[target.folderId] ?? 0) + (read ? -1 : 1))
        }))
      }
      setItems((current) => current.map((message) => (message.id === id ? { ...message, unread: !read } : message)))
      search.setResults((current) =>
        current.map((message) => (message.id === id ? { ...message, unread: !read } : message))
      )
      void dataSource
        .setRead([id], read)
        .then(() => refreshUnread())
        .catch((error) => reportError("标记已读失败", error, { quiet: true }))
    },
    [dataSource, itemsRef, refreshUnread, search.setResults, setItems, setUnreadCounts]
  )

  const toggleStar = useCallback(
    (id: string) => {
      let next = false
      setItems((current) =>
        current.map((message) => {
          if (message.id !== id) return message
          next = !message.starred
          return { ...message, starred: next }
        })
      )
      search.setResults((current) =>
        current.map((message) => (message.id === id ? { ...message, starred: !message.starred } : message))
      )
      void dataSource
        .setFlagged([id], next)
        .catch((error) => reportError("标记星标失败", error, { quiet: true }))
    },
    [dataSource, search.setResults, setItems]
  )

  const moveIds = useCallback(
    async (ids: string[], targetFolderId: string) => {
      if (ids.length === 0) return
      const idSet = new Set(ids)
      const toLocal = localFolders.some((folder) => folder.id === targetFolderId)
      if (toLocal) showNotice("正在移动到 MailDesk…", "neutral")
      try {
        const result = await dataSource.moveMessages(ids, targetFolderId)
        if (!result) return
        if (result.failed > 0) showNotice("移动失败 · 服务器拒绝了其中 " + result.failed + " 封")
        if (result.moved === 0) return
        setItems((current) => current.filter((message) => !idSet.has(message.id)))
        finishSearchRemoval(ids)
        setSelectedId((current) => (current && idSet.has(current) ? null : current))
        setSelectedIds([])
        // 成功时不重取整箱：本地 filter 就是终态；部分失败才回库兜底
        invalidate({
          folders: true,
          unread: true,
          ...(result.failed > 0 ? { allFolders: true } : {})
        })
      } catch (error) {
        showNotice("移动失败 · " + describeIpcError(error))
      }
    },
    [dataSource, localFolders, invalidate, finishSearchRemoval, setItems, setSelectedId, setSelectedIds, showNotice]
  )

  const moveMessage = useCallback(
    (id: string, targetFolderId: string) => {
      const ids = selectedIds.length > 1 && selectedIds.includes(id) ? selectedIds : [id]
      void moveIds(ids, targetFolderId)
    },
    [moveIds, selectedIds]
  )

  /** 右键「移动到… / 复制到…」：打开统一的目标文件夹弹窗 */
  const openTransfer = useCallback((mode: "move" | "copy", ids: string[]) => {
    if (ids.length === 0) return
    setTransfer({ mode, ids })
  }, [])

  const confirmTransfer = useCallback(
    async (targetFolderId: string) => {
      if (!transfer) return false
      const idSet = new Set(transfer.ids)
      try {
        if (transfer.mode === "move") {
          const result = await dataSource.moveMessages(transfer.ids, targetFolderId)
          if (!result) {
            setTransfer(null)
            return true
          }
          if (result.moved > 0) {
            setItems((current) => current.filter((message) => !idSet.has(message.id)))
            finishSearchRemoval(transfer.ids)
            setSelectedId((current) => (current && idSet.has(current) ? null : current))
            setSelectedIds([])
          }
          if (result.failed > 0) invalidate({ allFolders: true })
          showNotice(
            result.failed > 0
              ? `已移动 ${result.moved} 封，${result.failed} 封失败`
              : `已移动 ${result.moved} 封`,
            result.failed > 0 ? "error" : "neutral"
          )
        } else {
          const result = await dataSource.copyMessages(transfer.ids, targetFolderId)
          if (!result) {
            setTransfer(null)
            return true
          }
          invalidate({ allFolders: true })
          showNotice(
            result.failed > 0
              ? `已复制 ${result.copied} 封，${result.failed} 封失败`
              : `已复制 ${result.copied} 封`,
            result.failed > 0 ? "error" : "neutral"
          )
        }
        invalidate({ folders: true, unread: true })
        setTransfer(null)
        return true
      } catch (error) {
        showNotice((transfer.mode === "move" ? "移动失败 · " : "复制失败 · ") + describeIpcError(error))
        return false
      }
    },
    [transfer, dataSource, invalidate, finishSearchRemoval, setItems, setSelectedId, setSelectedIds, showNotice]
  )

  const restoreMessage = useCallback(
    (id: string) => {
      // MailDesk 本地「已删除」里的邮件复原到当前账户的归档文件夹（按需创建），其余一律回服务器收件箱
      const ids = selectedIds.length > 1 && selectedIds.includes(id) ? selectedIds : [id]
      const localTrashId = localFolders.find((folder) => folder.role === "trash")?.id
      if (folderId === localTrashId) {
        if (!activeAccountId) {
          showNotice("复原失败 · 找不到归档文件夹")
          return
        }
        void dataSource
          .ensureArchive(activeAccountId)
          .then((folder) => {
            if (!folder) {
              showNotice("复原失败 · 找不到归档文件夹")
              return
            }
            refreshFolders()
            void moveIds(ids, folder.id)
          })
          .catch((error) => showNotice("复原失败 · " + describeIpcError(error)))
        return
      }
      if (!inboxFolderId) {
        showNotice("复原失败 · 找不到收件箱")
        return
      }
      void moveIds(ids, inboxFolderId)
    },
    [activeAccountId, dataSource, folderId, localFolders, inboxFolderId, moveIds, refreshFolders, selectedIds, showNotice]
  )

  const deleteIds = useCallback(
    async (ids: string[]): Promise<void> => {
      if (ids.length === 0) return
      // 垃圾箱里的「删除」= 永久删除（服务端 EXPUNGE），其余先移到垃圾箱
      const idSet = new Set(ids)
      try {
        const result = await dataSource.removeMessages(ids, inTrash)
        if (!result) return
        if (result.failed > 0) showNotice("删除失败 · 服务器拒绝了其中 " + result.failed + " 封")
        if (result.deleted === 0) return
        setItems((current) => current.filter((message) => !idSet.has(message.id)))
        setSelectedId((current) => (current && idSet.has(current) ? null : current))
        setSelectedIds([])
        finishSearchRemoval(ids)
        // 删掉的邮件如果开着标签页，一起关掉（否则会留下一个打开就报错的空标签）
        tabs.remove(idSet)
        invalidate({
          folders: true,
          unread: true,
          ...(result.failed > 0 ? { allFolders: true } : {})
        })
      } catch (error) {
        showNotice("删除失败 · " + describeIpcError(error))
      }
    },
    [dataSource, inTrash, invalidate, finishSearchRemoval, setItems, setSelectedId, setSelectedIds, showNotice, tabs]
  )

  const deleteMessage = useCallback(
    (id: string) => {
      const ids = selectedIds.length > 1 && selectedIds.includes(id) ? selectedIds : [id]
      void deleteIds(ids)
    },
    [deleteIds, selectedIds]
  )

  // Delete / Backspace：有选中就批量删（与单条删除同一条 IPC，仍是服务器先行）
  const deleteSelected = useCallback(() => {
    const ids = selectedIds.length > 0 ? selectedIds : selectedId ? [selectedId] : []
    void deleteIds(ids)
  }, [deleteIds, selectedId, selectedIds])

  /** 侧栏「已删除」右键：先确认，再永久删除服务器与本地副本 */
  const requestEmptyTrash = useCallback(() => {
    const trash = liveFolders.find((folder) => folder.role === "trash")
    if (!trash) return
    setPurgeTarget({ label: "已删除", count: trash.totalCount, ids: null })
  }, [liveFolders])

  const emptyTrashNow = useCallback(async () => {
    const trash = liveFolders.find((folder) => folder.role === "trash")
    if (!trash) return
    try {
      const list = await dataSource.listFolderMessages(trash.id)
      if (list.length === 0) {
        showNotice("已删除是空的", "neutral")
        return
      }
      const ids = list.map((item) => item.id)
      const result = await dataSource.removeMessages(ids, true)
      if (!result) return
      const idSet = new Set(ids)
      // 开着标签页的邮件一起关掉，避免留下点开就报错的白标签
      tabs.remove(idSet)
      dropFolderCache(activeAccountId, trash.id)
      if (folderId === trash.id) {
        setItems([])
        setSelectedId(null)
        setSelectedIds([])
      }
      refreshAll()
      showNotice(
        result.failed > 0
          ? `已清空 ${result.deleted} 封，${result.failed} 封被服务器拒绝`
          : `已清空已删除（${result.deleted} 封）`,
        result.failed > 0 ? "error" : "neutral"
      )
    } catch (error) {
      showNotice("清空失败 · " + describeIpcError(error))
    }
  }, [
    activeAccountId,
    dataSource,
    dropFolderCache,
    folderId,
    liveFolders,
    refreshAll,
    setItems,
    setSelectedId,
    setSelectedIds,
    showNotice,
    tabs
  ])

  /** MailDesk 本地「已删除」右键：先确认，再永久删除其中的本地邮件 */
  const requestEmptyLocalTrash = useCallback(
    async (id: string) => {
      try {
        const list = await dataSource.listFolderMessages(id)
        if (list.length === 0) {
          showNotice("已删除是空的", "neutral")
          return
        }
        setPurgeTarget({ label: "已删除", count: list.length, ids: list.map((item) => item.id) })
      } catch (error) {
        showNotice("读取已删除失败 · " + describeIpcError(error))
      }
    },
    [dataSource, showNotice]
  )

  /** 分组右键「永久删除组内全部邮件」：先确认，再走同一条永久删除 */
  const requestPurgeMany = useCallback((ids: string[], label: string) => {
    if (ids.length === 0) return
    setPurgeTarget({ label, count: ids.length, ids })
  }, [])

  const performPurge = useCallback(async () => {
    if (!purgeTarget) return
    setPurging(true)
    try {
      if (purgeTarget.ids) await deleteIds(purgeTarget.ids)
      else await emptyTrashNow()
    } finally {
      setPurging(false)
      setPurgeTarget(null)
    }
  }, [purgeTarget, deleteIds, emptyTrashNow])

  /** 侧栏文件夹右键：整箱标为已读（服务端一次 STORE + 本地一次 SQL） */
  const markFolderRead = useCallback(
    async (id: string) => {
      try {
        const result = await dataSource.markFolderRead(id)
        if (!result) return
        const patch = (list: Message[]) =>
          list.map((message) => (message.folderId === id && message.unread ? { ...message, unread: false } : message))
        setItems(patch)
        search.setResults(patch)
        setUnreadCounts((current) => ({ ...current, [id]: 0 }))
        invalidate({ unread: true, allFolders: true })
        showNotice(
          result.updated > 0 ? `已将 ${result.updated} 封标为已读` : "这个文件夹没有未读邮件",
          "neutral"
        )
      } catch (error) {
        showNotice("标记已读失败 · " + describeIpcError(error))
      }
    },
    [dataSource, invalidate, search.setResults, setItems, setUnreadCounts, showNotice]
  )

  /** 文件夹右键「清空文件夹」：先弹确认，再把邮件移到「已删除」（服务端与 MailDesk 本地通用） */
  const requestEmptyFolder = useCallback(
    (id: string) => {
      const folder = liveFolders.find((item) => item.id === id) ?? localFolders.find((item) => item.id === id)
      if (!folder) return
      const label =
        navList.find((item) => item.id === id)?.label ??
        localFolders.find((item) => item.id === id)?.name ??
        folder.name
      setEmptyTarget({ id, label, total: folder.totalCount })
    },
    [liveFolders, localFolders, navList]
  )

  /**
   * 清空一个文件夹：把里面的邮件全部移到「已删除」（可恢复），不删服务器副本。
   * 页签保留（邮件还在，只是换了文件夹），刷新列表与角标。侧栏右键与邮箱管理共用。
   */
  const emptyFolderNow = useCallback(
    async (target: { id: string; label: string }) => {
      const result = await dataSource.trashAllFolder(target.id)
      if (!result) return null
      dropFolderCache(activeAccountId, target.id)
      if (folderId === target.id) {
        setItems([])
        setSelectedId(null)
        setSelectedIds([])
      }
      refreshAll()
      showNotice(
        result.failed > 0
          ? `已移动 ${result.moved} 封到已删除，${result.failed} 封失败`
          : `已将「${target.label}」中的 ${result.moved} 封移到已删除`,
        result.failed > 0 ? "error" : "neutral"
      )
      return result
    },
    [
      activeAccountId,
      dataSource,
      dropFolderCache,
      folderId,
      refreshAll,
      setItems,
      setSelectedId,
      setSelectedIds,
      showNotice
    ]
  )

  const performEmptyFolder = useCallback(async () => {
    if (!emptyTarget) return
    setEmptying(true)
    try {
      await emptyFolderNow(emptyTarget)
    } catch (error) {
      showNotice("清空失败 · " + describeIpcError(error))
    } finally {
      setEmptying(false)
      setEmptyTarget(null)
    }
  }, [emptyTarget, emptyFolderNow, showNotice])

  /** 邮箱管理里的删除：永久删除该文件夹的全部邮件（服务器 + 本地），失败只提示 */
  const emptyFolderFromManager = useCallback(
    async (id: string, label: string) => {
      try {
        const result = await dataSource.emptyFolder(id)
        if (!result) return null
        const openIds = tabs.tabs.flatMap((tab) =>
          tab.kind === "mail" && tab.message.folderId === id ? [tab.message.id] : []
        )
        tabs.remove(openIds)
        // 部分失败时保留列表，交给刷新从库里读回剩余行
        if (result.failed === 0) {
          dropFolderCache(activeAccountId, id)
          if (folderId === id) {
            setItems([])
            setSelectedId(null)
            setSelectedIds([])
          }
        }
        refreshAll()
        showNotice(
          result.stopped
            ? `已停止 · 已删除 ${result.deleted} 封，其余保留`
            : result.failed > 0
              ? `已删除 ${result.deleted} 封，${result.failed} 封被服务器拒绝`
              : `已清空「${label}」（${result.deleted} 封）`,
          result.stopped ? "neutral" : result.failed > 0 ? "error" : "neutral"
        )
        return result
      } catch (error) {
        showNotice("删除失败 · " + describeIpcError(error))
        return null
      }
    },
    [
      activeAccountId,
      dataSource,
      dropFolderCache,
      folderId,
      refreshAll,
      setItems,
      setSelectedId,
      setSelectedIds,
      showNotice,
      tabs
    ]
  )

  /** 邮箱管理里的本地文件夹删除：主进程分批清库 + 清缓存，不再由渲染层取全量 id */
  const emptyLocalFolderFromManager = useCallback(
    async (id: string, label: string) => {
      try {
        const result = await dataSource.emptyLocalFolder(id)
        if (!result) return null
        const openIds = tabs.tabs.flatMap((tab) =>
          tab.kind === "mail" && tab.message.folderId === id ? [tab.message.id] : []
        )
        tabs.remove(openIds)
        dropFolderCache(activeAccountId, id)
        if (folderId === id) {
          setItems([])
          setSelectedId(null)
          setSelectedIds([])
        }
        refreshAll()
        showNotice(
          result.failed > 0
            ? `已删除 ${result.deleted} 封，${result.failed} 封失败`
            : `已清空「${label}」（${result.deleted} 封）`,
          result.failed > 0 ? "error" : "neutral"
        )
        return result
      } catch (error) {
        showNotice("删除失败 · " + describeIpcError(error))
        return null
      }
    },
    [
      activeAccountId,
      dataSource,
      dropFolderCache,
      folderId,
      refreshAll,
      setItems,
      setSelectedId,
      setSelectedIds,
      showNotice,
      tabs
    ]
  )

  /** 组头右键：把一组邮件整体标已读 / 未读（乐观更新 + 回读未读角标） */
  const setReadMany = useCallback(
    (ids: string[], read: boolean) => {
      if (ids.length === 0) return
      const idSet = new Set(ids)
      const patch = (list: Message[]) =>
        list.map((message) => (idSet.has(message.id) ? { ...message, unread: !read } : message))
      setItems(patch)
      search.setResults(patch)
      void dataSource
        .setRead(ids, read)
        .then(() => refreshUnread())
        .catch((error) => showNotice("标记已读失败 · " + describeIpcError(error)))
    },
    [dataSource, refreshUnread, search.setResults, setItems, showNotice]
  )

  // Shift+U / 右键「全部标为已读」：一次 IPC 批量把当前列表里未读的标掉
  const markAllRead = useCallback(() => {
    const ids = baseMessages.filter((message) => message.unread).map((message) => message.id)
    if (ids.length === 0) return
    const idSet = new Set(ids)
    const patch = (list: Message[]) =>
      list.map((message) => (idSet.has(message.id) ? { ...message, unread: false } : message))
    setItems(patch)
    search.setResults(patch)
    // 乐观清掉当前箱角标；搜索态是跨文件夹的，等未读失效回读
    if (!search.active) setUnreadCounts((current) => ({ ...current, [folderId]: 0 }))
    void dataSource
      .setRead(ids, true)
      .then(() => refreshUnread())
      .catch((error) => reportError("标记已读失败", error, { quiet: true }))
  }, [baseMessages, dataSource, folderId, refreshUnread, search.active, search.setResults, setItems, setUnreadCounts])

  const runSync = useCallback(() => {
    void dataSource
      .runSync(activeAccountId ?? undefined)
      .catch((error) => reportError("手动同步失败", error, { quiet: true }))
  }, [activeAccountId, dataSource])

  return {
    markRead,
    toggleStar,
    moveIds,
    moveMessage,
    openTransfer,
    confirmTransfer,
    cancelTransfer: () => setTransfer(null),
    transfer,
    restoreMessage,
    deleteIds,
    deleteMessage,
    deleteSelected,
    requestEmptyTrash,
    emptyTrashNow,
    requestEmptyLocalTrash,
    requestPurgeMany,
    performPurge,
    purgeTarget,
    purging,
    cancelPurge: () => setPurgeTarget(null),
    markFolderRead,
    requestEmptyFolder,
    emptyFolderNow,
    performEmptyFolder,
    emptyTarget,
    emptying,
    cancelEmptyFolder: () => setEmptyTarget(null),
    emptyFolderFromManager,
    emptyLocalFolderFromManager,
    setReadMany,
    markAllRead,
    runSync,
    autoReadRef,
    autoReadTimer
  }
}
