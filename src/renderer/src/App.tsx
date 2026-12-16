import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import type { Account } from "@shared/types"
import { Reader } from "@/components/Reader"
import type { LocalFolderAction } from "@/components/LocalFolderDialog"
import { AppDialogs } from "@/components/AppDialogs"
import { SidebarPanel } from "@/components/SidebarPanel"
import { DocumentTabs } from "@/components/DocumentTabs"
import { TitleBar } from "@/components/TitleBar"
import { Toaster, toast } from "@/components/ui/toast"
import { useAppHotkeys } from "@/hooks/use-app-hotkeys"
import { useSyncChrome } from "@/hooks/use-sync-chrome"
import { WorkspacePane } from "@/components/WorkspacePane"
import { buildDocTabs } from "@/lib/app-tabs"
import { formatDuration } from "@/lib/format"
import { useSidebarPeek } from "@/hooks/use-sidebar-peek"
import { useListWidth } from "@/hooks/use-list-width"
import { useSearch } from "@/hooks/use-search"
import { useSyncFeed } from "@/hooks/use-sync-feed"
import { useDocumentTabs, ATTACHMENTS_TAB_ID, SYNC_TAB_ID } from "@/hooks/use-document-tabs"
import { useSettings } from "@/hooks/use-settings"
import { useAccounts } from "@/hooks/use-accounts"
import { useDataSource } from "@/lib/data-source"
import { useInvalidation } from "@/hooks/use-invalidation"
import { useFolders } from "@/hooks/use-folders"
import { useFolderMessages } from "@/hooks/use-folder-messages"
import { useMessageBody } from "@/hooks/use-message-body"
import { useMailActions } from "@/hooks/use-mail-actions"
import { setDragging } from "@/lib/drag-pause"
import { describeIpcError, mail } from "@/lib/ipc"
import { summaryToMessage } from "@/lib/live"
import type { Message } from "@/lib/message"
import { applyChrome, isDarkTheme } from "@/lib/theme"

export type { Density } from "@/lib/preferences"

/** 阅读器只在真正的输入变化时重渲染：App 每次状态更新（未读计数、同步事件、选中变化…）
 *  不再顺手把阅读器连同正文 iframe 一起重跑一遍（2026-12-07） */
const MemoReader = memo(Reader)

// 低频弹窗按需加载：首屏不再为它们付解析成本，第一次打开时才拉 chunk（2026-12-07）
export default function App() {
  // 只有浅色主题：启动时同步一次窗口底色
  useEffect(() => {
    applyChrome()
  }, [])

  const {
    accounts,
    setAccounts,
    activeAccountId,
    setActiveAccountId,
    onboarding,
    setOnboarding,
    version
  } = useAccounts()
  const hasAccounts = accounts.length > 0
  const dataSource = useDataSource(hasAccounts)

  const [accountsOpen, setAccountsOpen] = useState(false)
  const [accountEditingId, setAccountEditingId] = useState<string | null>(null)
  const [folderPickerOpen, setFolderPickerOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [accountToDelete, setAccountToDelete] = useState<Account | null>(null)
  const [deletingAccount, setDeletingAccount] = useState(false)
  const [mailboxOpen, setMailboxOpen] = useState(false)
  const [archiveOpen, setArchiveOpen] = useState(false)
  const [newLocalFolderOpen, setNewLocalFolderOpen] = useState(false)
  const [localFolderAction, setLocalFolderAction] = useState<LocalFolderAction | null>(null)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)

  // 列表滚动位置：页签模式下列表被卸载，切回文件夹页签时用它把位置还原（不触发渲染）
  const listScrollRef = useRef(0)
  // 正文滚动位置：按邮件 id 记住，切换页签后切回来还原阅读位置（2026-12-04 用户要求）
  const readerScrollRef = useRef(new Map<string, number>())
  // 列表栏与邮件标签共用同一个阅读器：邮件标签模式下让正文独占整块画布
  // 标题栏常驻搜索：query 为空的列表就是当前文件夹；有 query 时列表换成跨文件夹的搜索结果
  const search = useSearch({ dataSource })
  const tabs = useDocumentTabs()
  const attachmentsActive = tabs.activeId === ATTACHMENTS_TAB_ID
  const syncActive = tabs.activeId === SYNC_TAB_ID
  // 附件管理页签首次打开后保持挂载（用 hidden 藏起来）：切走再切回时筛选、排序、
  // 滚动位置和已加载的分页都还在（2026-12-04 用户要求记住页签状态）
  const [attachmentsPinned, setAttachmentsPinned] = useState(false)
  useEffect(() => {
    if (attachmentsActive) setAttachmentsPinned(true)
  }, [attachmentsActive])
  const attachmentsMounted = attachmentsPinned || attachmentsActive

  const settings = useSettings()
  const {
    density,
    collapsed,
    setCollapsed,
    fontSize,
    remoteImages,
    autoRead,
    theme,
    setTheme,
    darkHtmlBody,
    standardThreeLines,
    groupHeadersNonCompact,
    stickyGroupHeaders,
    showTimeNonCompact,
    fitWidth,
    setFitWidth,
    saveError
  } = settings

  // 主题只切换外壳/列表/弹窗的 token；body 与列表画布始终用 --card 保持可读
  useLayoutEffect(() => {
    const root = document.documentElement
    if (theme === "default") delete root.dataset.theme
    else root.dataset.theme = theme
    // macos.css 用 .dark 提供深色材质：深色组主题同时打开，避免 macOS 材质在深色下变白
    root.classList.toggle("dark", isDarkTheme(theme))
  }, [theme])

  const peek = useSidebarPeek(collapsed)
  const { width: listWidth, paneRef: listPaneRef, startResize, reset: resetListWidth } = useListWidth()

  // 一次性操作反馈（PRD 6.6）：成功用中性样式，只有失败才红色警告；自动消失。
  // 删除守卫按文件夹节流：服务端持续异常时，对账每轮都会拒绝，不能每次都弹一次
  const guardNoticeAt = useRef(new Map<string, number>())
  const showNotice = useCallback((message: string, tone: "neutral" | "error" = "error") => {
    toast.add({
      title: message,
      type: tone === "error" ? "error" : "success",
      timeout: tone === "error" ? 6000 : 3500,
      actionProps:
        tone === "error"
          ? { children: "日志", onClick: () => void mail.app.openLogFolder() }
          : undefined
    })
  }, [])

  const invalidation = useInvalidation()
  const { state: invalidationState, invalidate, refreshFolders, refreshUnread, refreshAll } = invalidation

  // 同步状态按账户分桶，这里只投影当前账户：第二个账户的后台进度不会覆盖当前账户
  const { feed: accountFeed } = useSyncFeed({
    live: hasAccounts,
    activeAccountId,
    onInvalidate: invalidate,
    onFirstSyncDone: ({ folders, messages, durationMs }) => {
      const parts = ["首次同步完成", `${folders} 个文件夹`, `${messages} 封`]
      if (durationMs !== undefined) parts.push(`用时 ${formatDuration(durationMs)}`)
      showNotice(parts.join(" · "), "neutral")
    },
    onArchiveDone: ({ archived, skipped, failed, stopped }) => {
      // 对话框可能已经关闭（后台继续），完成反馈统一放在这里
      if (archived === 0 && skipped === 0 && failed === 0 && !stopped) return
      const parts = [stopped ? `归档已停止 · 已归档 ${archived} 封` : `归档完成 · ${archived} 封`]
      if (skipped > 0) parts.push(`跳过 ${skipped}`)
      if (failed > 0) parts.push(`失败 ${failed}`)
      showNotice(parts.join(" · "), failed > 0 ? "error" : "neutral")
    },
    onGuard: (event) => {
      const now = Date.now()
      const lastAt = guardNoticeAt.current.get(event.folder) ?? 0
      if (now - lastAt < 10 * 60_000) return
      guardNoticeAt.current.set(event.folder, now)
      const detail =
        event.reason === "empty"
          ? "服务器返回空列表"
          : event.reason === "incomplete"
            ? "服务器列表扫描不完整"
            : `服务器只返回 ${Math.max(0, event.known - event.missing)} / ${event.known} 封`
      showNotice(
        `已阻止「${event.folder}」的一次批量删除（${detail}），本地邮件未改动`,
        "neutral"
      )
    }
  })
  const {
    state: syncState,
    error: syncError,
    lastSyncAt,
    startedAt: syncStartedAt,
    progress: syncProgress,
    bodies: bodyProgress,
    backfill,
    firstSync: firstSyncProgress
  } = accountFeed

  const [activeLabel, setActiveLabel] = useState<string | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  // 多选集合：Ctrl+点击逐条增减、Ctrl+A 全选；selectedId 同时是其中的「活动行」
  const [selectedIds, setSelectedIds] = useState<string[]>([])

  const folders = useFolders({ dataSource, accounts, activeAccountId, invalidation: invalidationState })
  const {
    liveFolders,
    localFolders,
    setUnreadCounts,
    attachmentFolders,
    attachmentQuery,
    setAttachmentQuery,
    folderId,
    setFolderId,
    navList,
    folderLabelOf,
    folderLabelOfPath,
    junkFolderId,
    inboxFolderId,
    moveTargets
  } = folders

  const { items, setItems, itemsRef, loading, folderMessages, dropFolderCache, dropFolderCaches } =
    useFolderMessages({ dataSource, activeAccountId, folderId, activeLabel, invalidation: invalidationState })

  // 当前阅读器实际显示的邮件：文件夹页签用 selectedId，邮件页签用页签自己的 id
  const readerMessageId = tabs.activeId === "folder" ? selectedId : (tabs.activeMessage?.id ?? null)
  // 选中邮件后才拉正文（PRD 7.6 懒加载）
  const { detail, setDetail, bodyState, bodyError, retryBody } = useMessageBody({
    dataSource,
    messageId: readerMessageId
  })

  // 搜索时列表数据换成跨文件夹的结果
  const baseMessages = search.active ? search.results : folderMessages
  const visible = baseMessages

  const selected = useMemo(() => {
    // 搜索结果可能来自别的文件夹，items 里找不到时回落到结果集
    const base =
      items.find((message) => message.id === selectedId) ??
      search.results.find((message) => message.id === selectedId)
    if (!base) return null
    if (detail && detail.id === base.id) {
      return {
        ...base,
        attachments: detail.attachments,
        body: detail.body,
        bodyHtml: detail.bodyHtml,
        hasAttachments: detail.hasAttachments
      }
    }
    return base
  }, [items, search.results, selectedId, detail])

  // 搜索结果是跨文件夹的：永久删除与否要看这封邮件自己所在的文件夹，而不是列表当前选中的箱子。
  // MailDesk 本地「已删除」（role = trash）同口径。
  const inTrash =
    (
      liveFolders.find((folder) => folder.id === (search.active ? selected?.folderId : folderId)) ??
      localFolders.find((folder) => folder.id === (search.active ? selected?.folderId : folderId))
    )?.role === "trash"

  const actions = useMailActions({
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
  })
  const {
    markRead,
    toggleStar,
    moveMessage,
    openTransfer,
    transfer,
    restoreMessage,
    deleteIds,
    deleteMessage,
    deleteSelected,
    requestPurgeMany,
    purgeTarget,
    emptyTarget,
    setReadMany,
    markAllRead,
    runSync,
    autoReadRef,
    autoReadTimer
  } = actions

  // 设置写库失败不能静默：用户看到开关动了，但下次启动回弹会像 bug
  useEffect(() => {
    if (saveError) showNotice("设置未能保存，请重试")
  }, [saveError, showNotice])

  // 切换账户：文件夹/列表由 activeAccountId 依赖自动重取，这里只清掉跨账户的选中态
  const switchAccount = useCallback(
    (id: string) => {
      setActiveAccountId(id)
      setActiveLabel(null)
      setSelectedId(null)
      setSelectedIds([])
      setDetail(null)
    },
    [setActiveAccountId, setDetail, setSelectedId, setSelectedIds]
  )
  const switchFolder = useCallback(
    (next: string) => {
      // 当前可能停在附件或邮件页签：点侧栏文件夹一律切回文件夹页签
      tabs.activate("folder")
      setActiveLabel(null)
      // 重复点同一个文件夹不再触发请求，否则骨架屏会永远停在那里
      if (next === folderId) return
      setFolderId(next)
      search.setQuery("")
      setSelectedId(null)
      setSelectedIds([])
    },
    [folderId, tabs.activate, setFolderId, search.setQuery, setSelectedId, setSelectedIds]
  )

  // 自动已读：停留 1.5s 才回写（PRD FR-03.4）；多选态（Ctrl+A/Ctrl+点击）不触发。
  // 自动已读只对「这一次选中的邮件」生效一次：右键「标为未读」不能被定时器改回已读。
  useEffect(() => {
    if (!selectedId) {
      autoReadRef.current = null
      return
    }
    if (autoReadRef.current === selectedId) return
    autoReadRef.current = selectedId
    if (!autoRead || selectedIds.length > 1 || selected?.unread !== true) return
    autoReadTimer.current = window.setTimeout(() => {
      autoReadTimer.current = null
      markRead(selectedId)
    }, 1500)
    return () => {
      if (autoReadTimer.current) {
        window.clearTimeout(autoReadTimer.current)
        autoReadTimer.current = null
      }
    }
  }, [selectedId, selectedIds.length, selected?.unread, markRead, autoRead, autoReadRef, autoReadTimer])

  const openAddAccount = useCallback(() => {
    setAccountEditingId(null)
    setAccountsOpen(true)
  }, [])

  const openEditAccount = useCallback((id: string) => {
    setAccountEditingId(id)
    setAccountsOpen(true)
  }, [])

  const removeAccount = useCallback(async () => {
    const account = accountToDelete
    if (!account) return
    setDeletingAccount(true)
    try {
      // 先拿这个账户的文件夹 id：删完就查不到，邮件页签与列表缓存都要按它清理
      const folderIds = await dataSource
        .listFolders(account.id)
        .then((list) => new Set(list.map((folder) => folder.id)))
        .catch(() => new Set<string>())
      await dataSource.removeAccount(account.id)
      // 关掉属于这个账户的邮件页签，否则正文/星标操作会落到已删除的邮件上
      const tabIds = tabs.tabs.flatMap((tab) =>
        tab.kind === "mail" && folderIds.has(tab.message.folderId) ? [tab.message.id] : []
      )
      tabs.remove(tabIds)
      dropFolderCaches(account.id, folderIds)
      // 搜索是跨账户的：删掉任何账户都要清掉当前结果，避免继续列出已删邮件
      search.clear()
      const next = accounts.filter((item) => item.id !== account.id)
      setAccounts(next)
      if (activeAccountId === account.id) {
        setActiveAccountId(next[0]?.id ?? null)
        // 不用假的 "inbox" id：清空列表与选中，文件夹 effect 会给新账户落回收件箱
        setFolderId("")
        setItems([])
        setDetail(null)
        setSelectedId(null)
        setSelectedIds([])
      }
      showNotice("账户已删除", "neutral")
    } catch (cause) {
      showNotice(describeIpcError(cause))
    } finally {
      setDeletingAccount(false)
      setAccountToDelete(null)
    }
  }, [
    accountToDelete,
    accounts,
    activeAccountId,
    dataSource,
    dropFolderCaches,
    search,
    setAccounts,
    setActiveAccountId,
    setFolderId,
    setItems,
    setDetail,
    setSelectedId,
    setSelectedIds,
    showNotice,
    tabs.tabs,
    tabs.remove
  ])

  const openMessageById = useCallback(
    async (id: string) => {
      try {
        const summary = await dataSource.getMessageSummary(id)
        if (!summary) {
          showNotice("邮件已不存在", "neutral")
          return
        }
        tabs.open(summaryToMessage(summary))
        setSelectedId(id)
        setSelectedIds([id])
      } catch {
        showNotice("打开邮件失败")
      }
    },
    [dataSource, tabs, setSelectedId, setSelectedIds, showNotice]
  )

  // 点托盘通知：打开对应邮件页签（不改变当前列表位置，附件页等入口也走同一个函数）
  useEffect(() => mail.notify.onOpen((id) => void openMessageById(id)), [openMessageById])

  // 换文件夹 / 进搜索 / 切标签页时回到「文件夹」页签：这几个动作都是导航，不该停在某封邮件的正文里
  useEffect(() => {
    tabs.reset()
  }, [folderId, search.active, activeLabel, tabs.reset])

  const select = useCallback(
    (id: string, additive = false, range = false) => {
      // Shift+点击：从当前活动行到点击行整段选中（不标已读，和 Ctrl+点击一致）
      if (range) {
        const anchor = selectedId ?? id
        const from = visible.findIndex((message) => message.id === anchor)
        const to = visible.findIndex((message) => message.id === id)
        if (from === -1 || to === -1) {
          setSelectedIds([id])
          setSelectedId(id)
          return
        }
        const [start, end] = from <= to ? [from, to] : [to, from]
        setSelectedIds(visible.slice(start, end + 1).map((message) => message.id))
        setSelectedId(id)
        return
      }
      if (!additive) {
        setSelectedIds([id])
        setSelectedId(id)
        markRead(id)
        return
      }
      // Ctrl+点击：只增减多选，不标已读（批量选中不该顺手把一堆信变成已读）
      const has = selectedIds.includes(id)
      const next = has ? selectedIds.filter((item) => item !== id) : [...selectedIds, id]
      setSelectedIds(next)
      setSelectedId(has ? (next[next.length - 1] ?? null) : id)
    },
    [markRead, selectedId, selectedIds, visible, setSelectedId, setSelectedIds]
  )

  // Ctrl+A：选中整个当前文件夹
  const selectAll = useCallback(() => {
    if (baseMessages.length === 0) return
    setSelectedIds(baseMessages.map((message) => message.id))
    setSelectedId((current) =>
      current && baseMessages.some((message) => message.id === current) ? current : baseMessages[0].id
    )
  }, [baseMessages, setSelectedId, setSelectedIds])

  const moveSelection = useCallback(
    (delta: number) => {
      if (visible.length === 0) return
      const index = visible.findIndex((message) => message.id === selectedId)
      const nextIndex = Math.min(Math.max(index === -1 ? 0 : index + delta, 0), visible.length - 1)
      const nextId = visible[nextIndex].id
      setSelectedId(nextId)
      setSelectedIds([nextId])
    },
    [visible, selectedId, setSelectedId, setSelectedIds]
  )

  // 任何弹窗打开时都暂停全局快捷键：否则在设置/确认框里按 Delete 会删到背后的邮件
  const anyDialogOpen =
    accountsOpen ||
    onboarding ||
    settingsOpen ||
    mailboxOpen ||
    archiveOpen ||
    newLocalFolderOpen ||
    localFolderAction !== null ||
    transfer !== null ||
    shortcutsOpen ||
    folderPickerOpen ||
    emptyTarget !== null ||
    purgeTarget !== null ||
    accountToDelete !== null

  // 阅读器（memo）依赖的回调必须引用稳定，否则 memo 形同虚设（2026-12-07）
  const toggleFitWidth = useCallback(() => setFitWidth((value) => !value), [setFitWidth])
  const clearSelection = useCallback(() => setSelectedIds([]), [setSelectedIds])

  useAppHotkeys({
    activeTabId: tabs.activeId,
    tabs,
    selectedId,
    selectedIds,
    markRead,
    toggleStar,
    markAllRead,
    deleteSelected,
    selectAll,
    moveSelection,
    toggleFitWidth,
    searchFocus: search.focus,
    setQuery: search.setQuery,
    setShortcutsOpen,
    runSync,
    setSettingsOpen,
    clearSelection,
    enabled: !anyDialogOpen
  })

  // 同步状态文案自己走时（SyncStatusLabel 内部定时器），App 不再为「N 分钟前」整棵树重渲染
  const syncing = syncState === "connecting" || syncState === "selecting" || syncState === "fetching"
  const { syncLabel, firstSyncBanner } = useSyncChrome({
    hasAccounts,
    syncState,
    syncError,
    syncStartedAt,
    syncProgress,
    bodyProgress,
    backfill,
    lastSyncAt,
    folderLabelOfPath,
    firstSyncProgress,
    activeAccountId,
    openSync: tabs.openSync,
    openEditAccount
  })

  // 侧栏展开/收起是 200ms 的宽度动画（动的是 gap，不是面板），期间正文宽度每帧都在变：先冻结测量，结束后补量一次
  const sidebarTimer = useRef<number | null>(null)
  const toggleSidebar = useCallback(() => {
    setDragging(true)
    if (sidebarTimer.current) window.clearTimeout(sidebarTimer.current)
    sidebarTimer.current = window.setTimeout(() => {
      sidebarTimer.current = null
      setDragging(false)
    }, 260)

    // 抽屉开着时点按钮 = 停靠：面板原地不动（transform 一直是 0），只让 gap 从 0 长到 220，
    // 画布因此向右让位；露出抽屉的那一帧就已经是最终位置，没有交接、没有二次移动（2026-11-27）
    peek.close()
    setCollapsed((value) => !value)
  }, [peek.close, setCollapsed])

  useEffect(
    () => () => {
      if (sidebarTimer.current) window.clearTimeout(sidebarTimer.current)
    },
    []
  )

  // 文档标签页（2026-11-27）：第一个固定是当前文件夹，双击邮件追加一个邮件标签
  const folderTabLabel = search.active
    ? "搜索"
    : (navList.find((item) => item.id === folderId)?.label ??
      localFolders.find((folder) => folder.id === folderId)?.name ??
      "邮件")
  const activeTabMessage = tabs.activeMessage
  // 正文是懒加载的（选中后才拉）：标签页里的 message 是列表摘要，要把 detail 合并进来才有正文
  const activeMessage = activeTabMessage
    ? detail && detail.id === activeTabMessage.id
      ? {
          ...activeTabMessage,
          attachments: detail.attachments,
          body: detail.body,
          bodyHtml: detail.bodyHtml,
          hasAttachments: detail.hasAttachments
        }
      : activeTabMessage
    : null

  const openMessageTab = useCallback(
    (id: string) => {
      const message = items.find((item) => item.id === id) ?? search.results.find((item) => item.id === id) ?? null
      if (!message) return
      tabs.open(message)
      setSelectedId(id)
      setSelectedIds([id])
    },
    [items, search.results, tabs, setSelectedId, setSelectedIds]
  )

  // 页签切换/关闭只动页签自己：不能改列表的选中项，否则切回文件夹页签时
  // 原来选中/在读的那封就被页签里的邮件顶掉了（2026-12-04 用户要求记住切换前的状态）
  const closeTab = useCallback((id: string) => tabs.close(id), [tabs.close])
  const activateTab = useCallback((id: string) => tabs.activate(id), [tabs.activate])
  const closeAllTabs = useCallback(() => tabs.closeAll(), [tabs.closeAll])

  // 列表滚动位置只对「同一个列表」有效：换箱 / 换搜索时清零，避免把上一箱的位置带到新列表上
  const listKey = `${folderId}|${activeLabel ?? ""}|${search.active ? "search" : "folder"}`
  const listKeyRef = useRef(listKey)
  if (listKeyRef.current !== listKey) {
    listKeyRef.current = listKey
    listScrollRef.current = 0
  }

  const selfAccount = accounts.find((item) => item.id === activeAccountId) ?? null
  const rememberReaderScroll = useCallback((id: string, top: number) => {
    readerScrollRef.current.set(id, top)
  }, [])
  const markUnread = useCallback((id: string) => markRead(id, false), [markRead])
  // MessageList 是 memo 组件：这几个内联箭头必须换成稳定引用，否则 memo 每次都失效
  const contextSelect = useCallback(
    (id: string) => {
      setSelectedId(id)
      setSelectedIds((current) => (current.includes(id) ? current : [id]))
    },
    [setSelectedId, setSelectedIds]
  )
  const rememberListScroll = useCallback((top: number) => {
    listScrollRef.current = top
  }, [])
  const deleteManyFromList = useCallback(
    (ids: string[]) => (inTrash ? requestPurgeMany(ids, "所选邮件") : deleteIds(ids)),
    [inTrash, requestPurgeMany, deleteIds]
  )
  const navigateFromReader = useCallback(
    (target: Message) => {
      // 抽屉里跳到别的文件夹的邮件：切箱、清搜索、选中并标已读
      setFolderId(target.folderId)
      search.setQuery("")
      setActiveLabel(null)
      setSelectedId(target.id)
      setSelectedIds([target.id])
      markRead(target.id)
    },
    [markRead, search.setQuery, setFolderId, setSelectedId, setSelectedIds]
  )

  const readerFor = (message: Message | null, wideBody = false) => (
    <MemoReader
      message={message}
      ownName={selfAccount?.displayName ?? undefined}
      ownEmail={selfAccount?.email}
      wideBody={wideBody}
      fontSize={fontSize}
      remoteImages={remoteImages}
      fitWidth={fitWidth}
      onToggleFitWidth={toggleFitWidth}
      bodyState={bodyState}
      bodyError={bodyError}
      onRetryBody={retryBody}
      darkBody={isDarkTheme(theme) && darkHtmlBody}
      initialScrollTop={message ? (readerScrollRef.current.get(message.id) ?? 0) : 0}
      onScrollTopChange={rememberReaderScroll}
      onToggleStar={toggleStar}
      onToggleUnread={markUnread}
      onSetRead={markRead}
      onMarkAllRead={markAllRead}
      junkFolderId={junkFolderId}
      onRestore={inTrash ? restoreMessage : undefined}
      onNavigate={navigateFromReader}
      moveTargets={moveTargets}
      onRequestTransfer={openTransfer}
      onMove={moveMessage}
      onDelete={deleteMessage}
      permanentDelete={inTrash === true}
    />
  )

  const docTabs = buildDocTabs(tabs, folderTabLabel)

  return (
    <div className="app-backdrop flex h-full flex-col overflow-hidden text-foreground">
      <TitleBar
        accounts={accounts}
        activeAccountId={activeAccountId}
        onSelectAccount={switchAccount}
        onAddAccount={openAddAccount}
        onEditAccount={openEditAccount}
        onDeleteAccount={(id) => {
          const account = accounts.find((item) => item.id === id)
          if (account) setAccountToDelete(account)
        }}
        onManageMailbox={() => setMailboxOpen(true)}
        onOpenArchive={() => setArchiveOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
        collapsed={collapsed}
        onToggleCollapsed={toggleSidebar}
        syncing={syncing}
        syncError={syncState === "error"}
        syncHint={syncLabel}
        onOpenSyncStatus={() => tabs.openSync()}
        hideSearch={syncActive}
        onHoverCollapsed={(hovering) => (hovering ? peek.open() : peek.closeSoon())}
        searchQuery={search.query}
        onSearchQueryChange={search.setQuery}
        searchScope={search.scope}
        onSearchScopeChange={search.setScope}
        searchFocusToken={search.focusToken}
        searchMode={attachmentsActive ? "attachments" : "mail"}
        attachmentQuery={attachmentQuery}
        onAttachmentQueryChange={setAttachmentQuery}
        density={density}
        onDensityChange={settings.setDensity}
        theme={theme}
        onThemeChange={setTheme}
        tabsSlot={
          <DocumentTabs
            tabs={docTabs}
            active={tabs.activeId}
            onActivate={activateTab}
            onClose={closeTab}
            onCloseAll={closeAllTabs}
            className="px-0"
          />
        }
      />
      {/* 工作区不再铺侧栏色：侧栏面板与标题栏都只有一层 `mac-material-sidebar`，
          两层叠在一起会让侧栏比标题栏更深（2026-12-07 用户反馈色差）。
          画布左上圆角的缺口现在透出 `.app-backdrop`，与标题栏同源。 */}
      <div className="relative flex min-h-0 flex-1">
        <SidebarPanel
          folders={folders}
          actions={actions}
          tabs={tabs}
          settings={settings}
          search={search}
          dataSource={dataSource}
          syncLabel={syncLabel}
          peek={peek}
          ctx={{
            accountEmail: selfAccount?.email,
            activeLabel,
            hasAccounts,
            collapsed,
            syncing,
            syncState,
            switchFolder,
            onClosePeek: peek.close,
            onOpenSettings: () => setSettingsOpen(true),
            setFolderPickerOpen,
            setMailboxOpen,
            setArchiveOpen,
            setNewLocalFolderOpen,
            setLocalFolderAction,
            setActiveLabel,
            showNotice,
            refreshFolders,
            setSelectedId
          }}
        />
        <WorkspacePane
          collapsed={collapsed}
          attachments={{
            mounted: attachmentsMounted,
            active: attachmentsActive,
            accounts,
            folders: attachmentFolders,
            query: attachmentQuery,
            onQueryChange: setAttachmentQuery,
            onOpenMessage: openMessageById
          }}
          sync={{ open: tabs.syncOpen, active: syncActive }}
          tabs={{ activeId: tabs.activeId, syncOpen: tabs.syncOpen }}
          listProps={{
            folderId,
            messages: visible,
            searching: search.active,
            searchBusy: search.searching,
            searchScopeLabel: search.scopeLabel,
            searchTotal: search.total,
            onExpandSearch: search.expand,
            resetKey: search.active ? search.query + "|" + search.scope : undefined,
            folderNameOf: search.active ? folderLabelOf : undefined,
            highlightQuery: search.active ? search.query.trim() : undefined,
            highlightScope: search.active ? search.scope : undefined,
            syncing,
            syncHint: syncLabel,
            banner: firstSyncBanner,
            noAccounts: !hasAccounts,
            selectedId,
            selectedIds,
            onClearSelection: clearSelection,
            onSelect: select,
            onOpenTab: openMessageTab,
            onToggleStar: toggleStar,
            onContextSelect: contextSelect,
            onSetRead: markRead,
            onMarkAllRead: markAllRead,
            onSetReadMany: setReadMany,
            onRequestTransfer: openTransfer,
            onDeleteMany: deleteManyFromList,
            onRequestPurge: requestPurgeMany,
            onMove: moveMessage,
            onDelete: deleteMessage,
            permanentDelete: inTrash === true,
            onRestore: inTrash ? restoreMessage : undefined,
            junkFolderId,
            density,
            standardThreeLines,
            groupHeadersNonCompact,
            stickyGroupHeaders,
            showTimeNonCompact,
            loading,
            width: listWidth,
            paneRef: listPaneRef,
            initialScrollTop: listScrollRef.current,
            onScrollOffset: rememberListScroll
          }}
          activeMessage={activeMessage}
          activeReader={activeMessage ? readerFor(activeMessage, true) : null}
          selectedReader={readerFor(selected)}
          startResize={startResize}
          resetListWidth={resetListWidth}
        />
      </div>

      <Toaster limit={4} />

      <AppDialogs
        settings={settings}
        settingsOpen={settingsOpen}
        setSettingsOpen={setSettingsOpen}
        accountsCtx={{
          accounts,
          setAccounts,
          activeAccountId,
          setActiveAccountId,
          onboarding,
          setOnboarding,
          accountsOpen,
          setAccountsOpen,
          accountEditingId,
          version,
          switchAccount
        }}
        folders={folders}
        actions={actions}
        ui={{
          mailboxOpen,
          setMailboxOpen,
          archiveOpen,
          setArchiveOpen,
          newLocalFolderOpen,
          setNewLocalFolderOpen,
          localFolderAction,
          setLocalFolderAction,
          shortcutsOpen,
          setShortcutsOpen,
          folderPickerOpen,
          setFolderPickerOpen,
          accountToDelete,
          setAccountToDelete,
          deletingAccount,
          selfAccountEmail: selfAccount?.email
        }}
        ctx={{
          tabs,
          setItems,
          setSelectedId,
          setSelectedIds,
          dropFolderCache,
          refreshFolders,
          refreshAll,
          showNotice,
          removeAccount,
          openAddAccount
        }}
      />
    </div>
  )
}
