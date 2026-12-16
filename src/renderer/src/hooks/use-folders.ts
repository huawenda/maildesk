import { useCallback, useEffect, useMemo, useState } from "react"
import type { Account, Folder } from "@shared/types"
import type { InvalidationState } from "@/hooks/use-invalidation"
import type { MailDataSource } from "@/lib/data-source"
import { folderDisplayLabel } from "@/lib/live"
import { reportError } from "@/lib/report-error"

export interface AttachmentFolderOptions {
  serverGroups: { accountId: string; label: string; folders: { id: string; label: string }[] }[]
  local: { id: string; label: string }[]
}

/**
 * 文件夹侧数据：当前账户的服务器文件夹、MailDesk 本地文件夹、未读计数、附件页文件夹下拉、
 * 当前选中的文件夹与导航派生。只订阅 invalidation 里的 folders / unread / all 版本号。
 */
export function useFolders({
  dataSource,
  accounts,
  activeAccountId,
  invalidation
}: {
  dataSource: MailDataSource
  accounts: Account[]
  activeAccountId: string | null
  invalidation: InvalidationState
}) {
  const [liveFolders, setLiveFolders] = useState<Folder[]>([])
  const [localFolders, setLocalFolders] = useState<Folder[]>([])
  const [unreadCounts, setUnreadCounts] = useState<Record<string, number>>({})
  // 附件管理页的搜索关键词：与邮件搜索共用标题栏胶囊，但各自独立记忆
  const [attachmentQuery, setAttachmentQuery] = useState("")
  const [attachmentFolders, setAttachmentFolders] = useState<AttachmentFolderOptions>({
    serverGroups: [],
    local: []
  })
  const [folderId, setFolderId] = useState<string>("inbox")

  // 拉文件夹清单，并保证当前选中项有效
  useEffect(() => {
    let cancelled = false
    dataSource
      .listFolders(activeAccountId ?? undefined)
      .then((list) => {
        if (cancelled) return
        setLiveFolders(list)
        // 容器目录（\Noselect）不可选中：旧选中项若落在容器上，落回收件箱
        const selectable = new Set(
          dataSource
            .navFolders(list)
            .filter((folder) => folder.selectable)
            .map((folder) => folder.id)
        )
        setFolderId((current) =>
          selectable.has(current)
            ? current
            : (list.find((folder) => folder.role === "inbox")?.id ?? [...selectable][0] ?? current)
        )
      })
      .catch((error) => reportError("加载文件夹失败", error, { quiet: true }))
    return () => {
      cancelled = true
    }
  }, [dataSource, activeAccountId, invalidation.folders])

  // MailDesk 本地文件夹（归档目标）：不随账户切换，归档后靠 folders 版本号刷新
  useEffect(() => {
    let cancelled = false
    dataSource
      .listLocalFolders()
      .then((list) => {
        if (!cancelled) setLocalFolders(list)
      })
      .catch((error) => reportError("加载本地文件夹失败", error, { quiet: true }))
    return () => {
      cancelled = true
    }
  }, [dataSource, invalidation.folders])

  // 未读数每次都从库里重算，避免用已加载的一页去数
  useEffect(() => {
    let cancelled = false
    dataSource
      .unreadCounts()
      .then((counts) => {
        if (!cancelled) setUnreadCounts(counts)
      })
      .catch((error) => reportError("加载未读计数失败", error, { quiet: true }))
    return () => {
      cancelled = true
    }
  }, [dataSource, activeAccountId, invalidation.folders, invalidation.unread, invalidation.all])

  // 附件管理页的文件夹下拉：覆盖所有账户（页面本来是全账户汇总），按账户分组
  useEffect(() => {
    let cancelled = false
    dataSource
      .listFolders()
      .then((list) => {
        if (cancelled) return
        const enabled = list.filter((folder) => folder.enabled && !folder.local)
        setAttachmentFolders({
          serverGroups: accounts
            .map((account) => ({
              accountId: account.id,
              label: account.email,
              folders: enabled
                .filter((folder) => folder.accountId === account.id)
                .map((folder) => ({ id: folder.id, label: folderDisplayLabel(folder) }))
            }))
            .filter((group) => group.folders.length > 0),
          local: list
            .filter((folder) => folder.enabled && folder.local)
            .map((folder) => ({ id: folder.id, label: folderDisplayLabel(folder) }))
        })
      })
      .catch((error) => reportError("加载附件页文件夹失败", error, { quiet: true }))
    return () => {
      cancelled = true
    }
  }, [dataSource, invalidation.folders, accounts])

  // 侧栏只展示用户勾选过的文件夹；演示数据源直接给 DEMO_NAV
  const navList = useMemo(() => dataSource.navFolders(liveFolders), [dataSource, liveFolders])

  // 侧栏 MailDesk 分组只展示当前选中账户的归档文件夹（其他账户的归档文件夹仍可在移动到/附件页使用）
  const sidebarLocalFolders = useMemo(
    () =>
      localFolders.filter(
        (folder) => !folder.archiveAccountId || folder.archiveAccountId === activeAccountId
      ),
    [localFolders, activeAccountId]
  )

  // 搜索结果跨文件夹：紧凑视图最后一列要显示每封邮件所在的文件夹名
  const folderLabelOf = useCallback(
    (id: string) => {
      // MailDesk 本地文件夹带前缀，避免与服务器文件夹同名（例如两个「已删除」）混淆
      const local = localFolders.find((folder) => folder.id === id)
      if (local) return `MailDesk · ${local.name}`
      // 先走侧栏的本地化名称（INBOX → 收件箱），再退回服务器原名
      return (
        navList.find((item) => item.id === id)?.label ??
        liveFolders.find((folder) => folder.id === id)?.name ??
        ""
      )
    },
    [navList, liveFolders, localFolders]
  )

  const folderLabelOfPath = useCallback(
    (path: string) => {
      const folder = liveFolders.find((item) => item.path === path)
      return (folder && navList.find((item) => item.id === folder.id)?.label) || path
    },
    [liveFolders, navList]
  )

  // 「标为垃圾邮件」的目标：当前就在垃圾箱时不显示这一项
  const junkFolderId = useMemo(() => {
    const junk = liveFolders.find((folder) => folder.role === "junk")
    return junk && junk.id !== folderId ? junk.id : undefined
  }, [liveFolders, folderId])

  // 「复原」的目标：垃圾箱里的邮件一律移回收件箱
  const inboxFolderId = useMemo(
    () => liveFolders.find((folder) => folder.role === "inbox")?.id,
    [liveFolders]
  )

  // 「快速移动」子菜单：服务端文件夹直接列；MailDesk 本地文件夹用分组标题 + 纯名称
  const moveTargets = useMemo(() => {
    const customIds = new Set(liveFolders.filter((folder) => folder.role === null).map((folder) => folder.id))
    const targets: { id: string; label: string; dividerBefore?: boolean; local?: boolean }[] = navList
      .filter((item) => item.selectable && item.id !== folderId)
      .map((item) => ({ id: item.id, label: item.label }))
    const boundary = targets.findIndex((item) => customIds.has(item.id))
    if (boundary > 0) targets[boundary] = { ...targets[boundary], dividerBefore: true }
    localFolders
      .filter((folder) => folder.id !== folderId)
      .forEach((folder, index) => {
        targets.push({
          id: folder.id,
          label: folder.name,
          dividerBefore: index === 0,
          local: true
        })
      })
    return targets
  }, [navList, folderId, liveFolders, localFolders])

  const trashFolder = useMemo(
    () => liveFolders.find((folder) => folder.role === "trash"),
    [liveFolders]
  )

  const fallbackFolderTotals = useMemo(() => dataSource.initialFolderTotals(), [dataSource])

  return {
    liveFolders,
    setLiveFolders,
    localFolders,
    setLocalFolders,
    unreadCounts,
    setUnreadCounts,
    attachmentFolders,
    attachmentQuery,
    setAttachmentQuery,
    folderId,
    setFolderId,
    navList,
    sidebarLocalFolders,
    folderLabelOf,
    folderLabelOfPath,
    junkFolderId,
    inboxFolderId,
    moveTargets,
    trashFolder,
    fallbackFolderTotals
  }
}
