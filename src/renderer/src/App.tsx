import { memo, lazy, Suspense, startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, ViewTransition } from "react"
import type { Account, Folder } from "@shared/types"
import { AccountDialog } from "@/components/AccountDialog"
import { MessageList } from "@/components/MessageList"
import { Reader } from "@/components/Reader"
import { FolderPickerDialog } from "@/components/FolderPickerDialog"
import { EmptyFolderDialog, type EmptyFolderTarget } from "@/components/EmptyFolderDialog"
import { PurgeDialog, type PurgeTarget } from "@/components/PurgeDialog"
import { DeleteAccountDialog } from "@/components/DeleteAccountDialog"
import { TransferDialog } from "@/components/TransferDialog"
import { NewFolderDialog } from "@/components/NewFolderDialog"
import { LocalFolderDialog, type LocalFolderAction } from "@/components/LocalFolderDialog"
import { SyncStatusLabel } from "@/components/SyncStatusLabel"
import { FirstSyncCard } from "@/components/FirstSyncCard"
import { DocumentTabs } from "@/components/DocumentTabs"
import { Sidebar } from "@/components/Sidebar"
import { TitleBar } from "@/components/TitleBar"
import { Deferred } from "@/components/Deferred"
import { Toaster, toast } from "@/components/ui/toast"
import { useHotkeys } from "@/lib/hotkeys"
import { useSidebarPeek } from "@/hooks/use-sidebar-peek"
import { useListWidth } from "@/hooks/use-list-width"
import { useSearch } from "@/hooks/use-search"
import { useSyncFeed } from "@/hooks/use-sync-feed"
import { useDocumentTabs, ATTACHMENTS_TAB_ID, SYNC_TAB_ID } from "@/hooks/use-document-tabs"
import { useSettings } from "@/hooks/use-settings"
import { setDragging } from "@/lib/drag-pause"
import { describeIpcError, mail } from "@/lib/ipc"
import { detailToMessage, folderDisplayLabel, summaryToMessage, visibleNavList, type NavFolder } from "@/lib/live"
import { folders as demoFolders, messages as seedMessages } from "@/lib/mock"
import type { Message } from "@/lib/message"
import { applyChrome, isDarkTheme } from "@/lib/theme"
import { cn } from "@/lib/utils"

export type { Density } from "@/lib/preferences"

/** 首次同步用时：秒级以内写秒，超过一分钟写「N 分 M 秒」。 */
const formatDuration = (ms: number): string => {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 60) return `${seconds} 秒`
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  return rest > 0 ? `${minutes} 分 ${rest} 秒` : `${minutes} 分`
}

/** 当前账户选择持久化：重启后回到上次看的那家，找不到就回落到第一个账户。 */
const ACTIVE_ACCOUNT_KEY = "maildesk.activeAccount"

const readActiveAccount = (): string | null => {
  try {
    return window.localStorage.getItem(ACTIVE_ACCOUNT_KEY)
  } catch {
    return null
  }
}

const DEMO_NAV: NavFolder[] = demoFolders.map((folder) => ({  id: folder.id,
  label: folder.label,
  icon: folder.icon,
  depth: 0,
  selectable: true,
  parentId: null
}))

/** 侧栏宽度：白卡左边距、gap 宽度、面板宽度都用它 */
const SIDEBAR_WIDTH = 220

/** 阅读器只在真正的输入变化时重渲染：App 每次状态更新（未读计数、同步事件、选中变化…）
 *  不再顺手把阅读器连同正文 iframe 一起重跑一遍（2026-12-07） */
const MemoReader = memo(Reader)

// 低频弹窗按需加载：首屏不再为它们付解析成本，第一次打开时才拉 chunk（2026-12-07）
const SettingsDialog = lazy(() =>
  import("@/components/SettingsDialog").then((module) => ({ default: module.SettingsDialog }))
)
const SyncStatusPage = lazy(() =>
  import("@/components/SyncStatusPage").then((module) => ({ default: module.SyncStatusPage }))
)
const ArchiveDialog = lazy(() =>
  import("@/components/ArchiveDialog").then((module) => ({ default: module.ArchiveDialog }))
)
const MailboxManageDialog = lazy(() =>
  import("@/components/MailboxManageDialog").then((module) => ({ default: module.MailboxManageDialog }))
)
const ShortcutDialog = lazy(() =>
  import("@/components/ShortcutDialog").then((module) => ({ default: module.ShortcutDialog }))
)
// 附件管理页只有开了页签才用，同样拆出去；首次打开会先按空内容挂载，chunk 到位后再渲染
const AttachmentsPage = lazy(() =>
  import("@/components/AttachmentsPage").then((module) => ({ default: module.AttachmentsPage }))
)
/** 邮件列表只在数据/布局变化时重渲染：App 的其它状态（弹窗、页签、同步事件）不再带它一起跑 */
const MemoMessageList = memo(MessageList)


export default function App() {
  const [version, setVersion] = useState<string>()

  // 只有浅色主题：启动时同步一次窗口底色
  useEffect(() => {
    applyChrome()
  }, [])
  const [accounts, setAccounts] = useState<Account[]>([])
  const [activeAccountId, setActiveAccountId] = useState<string | null>(null)
  const [accountsOpen, setAccountsOpen] = useState(false)
  // 首次进入时一个账户都没有：强制弹出添加账户，保存成功前不能关（2026-11-29 用户要求）
  const [onboarding, setOnboarding] = useState(false)
  const [accountEditingId, setAccountEditingId] = useState<string | null>(null)
  const [folderPickerOpen, setFolderPickerOpen] = useState(false)
  const [liveFolders, setLiveFolders] = useState<Folder[]>([])
  const [folderTick, setFolderTick] = useState(0)
  // 侧栏角标以本地库为准（和列表未读态同源），fileId -> 未读数
  const [unreadCounts, setUnreadCounts] = useState<Record<string, number>>({})
  // 附件管理页的搜索关键词：与邮件搜索共用标题栏胶囊，但各自独立记忆
  const [attachmentQuery, setAttachmentQuery] = useState("")
  const [localFolders, setLocalFolders] = useState<Folder[]>([])
  const [unreadTick, setUnreadTick] = useState(0)
  const itemsRef = useRef<Message[]>(seedMessages)
  /**
   * 文件夹列表的内存缓存（key = 账户|文件夹）：切回来先显示旧数据再后台刷新，
   * 避免每次切换都先闪骨架屏、等一次 IPC + SQL（2026-11-29）。
   */
  const folderCacheRef = useRef(new Map<string, Message[]>())

  const [items, setItems] = useState<Message[]>(seedMessages)
  const [folderId, setFolderId] = useState<string>("inbox")
  const [activeLabel, setActiveLabel] = useState<string | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  // 多选集合：Ctrl+点击逐条增减、Ctrl+A 全选；selectedId 同时是其中的「活动行」
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  // 文档标签页：第一个是当前文件夹（不可关），双击列表里的邮件会追加一个邮件标签
  const [detail, setDetail] = useState<Message | null>(null)
  /** 正文懒加载状态：避免慢请求/失败时只剩一块无法解释的空白 */
  const [bodyState, setBodyState] = useState<"idle" | "loading" | "ready" | "error">("idle")
  const [bodyError, setBodyError] = useState<string | null>(null)
  const [bodyRetry, setBodyRetry] = useState(0)
  // 列表滚动位置：页签模式下列表被卸载，切回文件夹页签时用它把位置还原（不触发渲染）
  const listScrollRef = useRef(0)
  // 正文滚动位置：按邮件 id 记住，切换页签后切回来还原阅读位置（2026-12-04 用户要求）
  const readerScrollRef = useRef(new Map<string, number>())
  // 标题栏常驻搜索：query 为空的列表就是当前文件夹；有 query 时列表换成跨文件夹的搜索结果
  // ��栏：**始终绝对定位**的面板 + 一个只占位的 gap。
  // 面板靠 transform 滑入滑出（合成器动画，列表一帧都不重绘）；gap 的宽度 = 侧栏是否占位，
  // 停靠/展开时 gap 从 0 过渡到 220，画布就是被它推向右的。
  // 参考 shadcn 的 Peek & Pin（gap + absolute panel）与 OpenCode 的 sidebar-peek。
  const {
    density,
    setDensity,
    collapsed,
    setCollapsed,
    fontSize,
    setFontSize,
    pageSize,
    setPageSize,
    remoteImages,
    setRemoteImages,
    autoRead,
    setAutoRead,
    theme,
    setTheme,
    darkHtmlBody,
    setDarkHtmlBody,
    standardThreeLines,
    setStandardThreeLines,
    groupHeadersNonCompact,
    setGroupHeadersNonCompact,
    stickyGroupHeaders,
    setStickyGroupHeaders,
    showTimeNonCompact,
    setShowTimeNonCompact,
    folderCountModes,
    setFolderCountModes,
    closeToTray,
    setCloseToTray,
    windowRoundedCorners,
    setWindowRoundedCorners,
    fitWidth,
    setFitWidth,
    attachmentPrefetch,
    setAttachmentPrefetch,
    attachmentPrefetchMaxMb,
    setAttachmentPrefetchMaxMb,
    bodyConcurrency,
    setBodyConcurrency,
    bodyPrefetchDays,
    setBodyPrefetchDays,
    saveError
  } = useSettings()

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
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [emptyTarget, setEmptyTarget] = useState<EmptyFolderTarget | null>(null)
  const [emptying, setEmptying] = useState(false)
  // 永久删除确认：ids = null 表示清空整个回收站；有 ids 表示永久删除某个分组
  const [purgeTarget, setPurgeTarget] = useState<(PurgeTarget & { ids: string[] | null }) | null>(null)
  const [purging, setPurging] = useState(false)
  const [accountToDelete, setAccountToDelete] = useState<Account | null>(null)
  const [deletingAccount, setDeletingAccount] = useState(false)
  const [mailboxOpen, setMailboxOpen] = useState(false)
  const [archiveOpen, setArchiveOpen] = useState(false)
  const [newLocalFolderOpen, setNewLocalFolderOpen] = useState(false)
  const [localFolderAction, setLocalFolderAction] = useState<LocalFolderAction | null>(null)
  const [transfer, setTransfer] = useState<{ mode: "move" | "copy"; ids: string[] } | null>(null)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [refreshTick, setRefreshTick] = useState(0)

  // 一次性操作反馈（PRD 6.6）：成功用中性样式，只有失败才红色警告；自动消失。
  // 放在 useSyncFeed 之前：删除守卫的提示在订阅回调里就要用到 showNotice。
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

  const live = accounts.length > 0
  const search = useSearch({ live, items })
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
  // 同步状态按账户分桶，这里只投影当前账户：第二个账户的后台进度不会覆盖当前账户
  const { feed: accountFeed } = useSyncFeed({
    live,
    activeAccountId,
    onFolderTick: () => setFolderTick((tick) => tick + 1),
    onRefresh: () => setRefreshTick((tick) => tick + 1),
    onUnread: () => setUnreadTick((tick) => tick + 1),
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

  useEffect(() => {
    let cancelled = false
    mail.accounts
      .list()
      .then((list) => {
        if (cancelled) return
        setAccounts(list)
        setActiveAccountId((current) => {
          if (current) return current
          const saved = readActiveAccount()
          return (saved && list.some((account) => account.id === saved) ? saved : null) ?? list[0]?.id ?? null
        })
        // 只有「启动时一个账户都没有」才进入强制添加流程；运行中删光最后一个账户不重复弹
        if (list.length === 0) setOnboarding(true)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (!activeAccountId) return
    try {
      window.localStorage.setItem(ACTIVE_ACCOUNT_KEY, activeAccountId)
    } catch {
      // 隐私模式写不进去不影响功能
    }
  }, [activeAccountId])

  useEffect(() => {
    window.mail.app
      .getInfo()
      .then((info) => setVersion(info.version))
      .catch(() => setVersion(undefined))
  }, [])

  // 真实模式：拉文件夹清单，并保证当前选中项有效
  useEffect(() => {
    if (!live) return
    let cancelled = false
    mail.folders
      .list(activeAccountId ?? undefined)
      .then((list) => {
        if (cancelled) return
        setLiveFolders(list)
        // 容器目录（\Noselect）不可选中：旧选中项若落在容器上，落回收件箱
        const selectable = new Set(
          visibleNavList(list).filter((folder) => folder.selectable)
            .map((folder) => folder.id)
        )
        setFolderId((current) =>
          selectable.has(current)
            ? current
            : (list.find((folder) => folder.role === "inbox")?.id ?? [...selectable][0] ?? current)
        )
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [live, activeAccountId, folderTick])

  // 真实模式：一次取整个文件夹（本地库已全量下载，界面不再分页）
  useEffect(() => {
    if (!live) return
    let cancelled = false
    const cacheKey = `${activeAccountId ?? ""}|${folderId}`
    const cached = folderCacheRef.current.get(cacheKey)
    if (cached) {
      // 切回看过的文件夹：先用缓存渲染，不闪骨架屏。
      // 整箱几百到上万行，交给 transition：输入框、页签这些紧急更新不必排在列表渲染后面
      startTransition(() => {
        setItems(cached)
        setLoading(false)
      })
    } else {
      setLoading(true)
    }
    mail.messages
      .list(folderId)
      .then((list) => {
        if (cancelled) return
        const next = list.map(summaryToMessage)
        folderCacheRef.current.delete(cacheKey)
        folderCacheRef.current.set(cacheKey, next)
        // 只留最近 8 个文件夹，避免长期运行把内存吃满
        while (folderCacheRef.current.size > 8) {
          const oldest = folderCacheRef.current.keys().next().value
          if (oldest === undefined) break
          folderCacheRef.current.delete(oldest)
        }
        // 列表落地同样走 transition（与缓存路径同口径）
        startTransition(() => {
          setItems(next)
          setLoading(false)
        })
      })
      .catch(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [live, activeAccountId, folderId, refreshTick])

  useEffect(() => {
    itemsRef.current = items
  }, [items])

  // 未读数每次都从库里重算，避免用已加载的一页去数（那会得到 126 而不是 255 这种错数）
  useEffect(() => {
    if (!live) return
    let cancelled = false
    mail.messages
      .unreadCounts()
      .then((counts) => {
        if (!cancelled) setUnreadCounts(counts)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [live, activeAccountId, folderTick, refreshTick, unreadTick])

  // MailDesk 本地文件夹（归档目标）：不随账户切换，归档后靠 folderTick 刷新
  useEffect(() => {
    if (!live) {
      setLocalFolders([])
      return
    }
    let cancelled = false
    mail.folders
      .local()
      .then((list) => {
        if (!cancelled) setLocalFolders(list)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [live, folderTick])

  // 侧栏 MailDesk 分组只展示当前选中账户的归档文件夹（其他账户的归档文件夹仍可在移动到/附件页使用）
  const sidebarLocalFolders = useMemo(
    () =>
      localFolders.filter(
        (folder) => !folder.archiveAccountId || folder.archiveAccountId === activeAccountId
      ),
    [localFolders, activeAccountId]
  )

  // 当前阅读器实际显示的邮件：文件夹页签用 selectedId，邮件页签用页签自己的 id
  const readerMessageId = tabs.activeId === "folder" ? selectedId : (tabs.activeMessage?.id ?? null)

  // 同步事件：状态灯 + 新邮件到达后刷新
  // 选中邮件后才拉正文（PRD 7.6 懒加载）
  useEffect(() => {
    if (!live || !readerMessageId) {
      setDetail(null)
      setBodyState("idle")
      setBodyError(null)
      return
    }
    let cancelled = false
    setBodyState("loading")
    setBodyError(null)
    mail.messages
      .get(readerMessageId)
      .then((message) => {
        if (cancelled) return
        setDetail(detailToMessage(message))
        setBodyState("ready")
      })
      .catch((error) => {
        if (cancelled) return
        setBodyState("error")
        setBodyError(describeIpcError(error))
      })
    return () => {
      cancelled = true
    }
  }, [live, readerMessageId, bodyRetry])

  // 侧栏只展示用户勾选过的文件夹；hidden 的仍在库里，可以在「选择文件夹」里重新勾上
  const navList = live ? visibleNavList(liveFolders) : DEMO_NAV

  // 搜索结果跨文件夹：紧凑视图最后一列要显示每封邮件所在的文件夹名
  const folderLabelOf = useCallback(
    (id: string) => {
      if (!live) return DEMO_NAV.find((folder) => folder.id === id)?.label ?? ""
      // MailDesk 本地文件夹带前缀，避免与服务器文件夹同名（例如两个「已删除」）混淆
      const local = localFolders.find((folder) => folder.id === id)
      if (local) return `MailDesk · ${local.name}`
      // 先走侧栏的本地化名称（INBOX → 收件箱），再退回服务器原名
      return (
        navList.find((folder) => folder.id === id)?.label ??
        liveFolders.find((folder) => folder.id === id)?.name ??
        ""
      )
    },
    [live, navList, liveFolders, localFolders]
  )

  // 演示模式在内存里分文件夹；真实模式 items 已经是当前文件夹的一页
  const folderMessages = useMemo(() => {
    const list = live ? items : items.filter((message) => message.folderId === folderId)
    if (activeLabel) return list.filter((message) => message.labels.includes(activeLabel))
    return list
  }, [items, folderId, activeLabel, live])

  // 附件管理页的文件夹下拉：要覆盖所有账户（页面本来就是全账户汇总），
  // 不能直接复用只装当前账户的 liveFolders（2026-12-04）。
  // 按邮箱账户分组：每个账户一个小标题，组内只写文件夹名（2026-12-14 用户要求）
  const [attachmentFolders, setAttachmentFolders] = useState<{
    serverGroups: { accountId: string; label: string; folders: { id: string; label: string }[] }[]
    local: { id: string; label: string }[]
  }>({ serverGroups: [], local: [] })
  useEffect(() => {
    if (!live) {
      setAttachmentFolders({ serverGroups: [], local: [] })
      return
    }
    let cancelled = false
    mail.folders
      .list()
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
      .catch((error) => {
        console.error("load attachment folder options failed", error)
      })
    return () => {
      cancelled = true
    }
  }, [live, folderTick, accounts])

  // 搜索时列表数据换成跨文件夹的结果（2026-11-27 起没有「全部 / 未读 / 有附件」筛选页签，这一栏改成文档标签）
  const baseMessages = search.active ? search.results : folderMessages
  const visible = baseMessages

  const selected = useMemo(() => {
    // 搜索结果可能来自别的文件夹，items 里找不到时回落到结果集
    const base = items.find((message) => message.id === selectedId) ?? search.results.find((message) => message.id === selectedId)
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

  // 切换账户：文件夹/列表由 activeAccountId 依赖自动重取，这里只清掉跨账户的选中态
  const switchAccount = useCallback((id: string) => {
    setActiveAccountId(id)
    setActiveLabel(null)
    setSelectedId(null)
    setSelectedIds([])
    setDetail(null)
  }, [])
  const switchFolder = useCallback(
    (next: string) => {
      // 当前可能停在附件或邮件页签：点侧栏文件夹一律切回文件夹页签
      // （即使点的就是当前文件夹，也要从附件页签退回来，2026-12-04 用户要求）
      tabs.activate("folder")
      setActiveLabel(null)
      // 重复点同一个文件夹不再触发请求，否则骨架屏会永远停在那里
      if (next === folderId) return
      setFolderId(next)
      search.setQuery("")
      setSelectedId(null)
      setSelectedIds([])
      // 真实模式的骨架屏由取数 effect 自己开关，避免两条 loading 路径互相打脸
      if (!live) {
        setLoading(true)
        window.setTimeout(() => setLoading(false), 180)
      }
    },
    [live, folderId, tabs.activate]
  )

  // 选中后 1.5s 自动已读的定时器；用户手动「标为未读」时要能取消掉它
  const autoReadRef = useRef<string | null>(null)
  const autoReadTimer = useRef<number | null>(null)

  const markRead = useCallback(
    (id: string, read = true) => {
      if (!read && autoReadTimer.current) {
        window.clearTimeout(autoReadTimer.current)
        autoReadTimer.current = null
      }
      const target = itemsRef.current.find((message) => message.id === id)
      if (target && target.unread === read) {
        // 乐观更新角标，随后用 unreadTick 让库里的真实值覆盖
        setUnreadCounts((current) => ({
          ...current,
          [target.folderId]: Math.max(0, (current[target.folderId] ?? 0) + (read ? -1 : 1))
        }))
      }
      setItems((current) => current.map((message) => (message.id === id ? { ...message, unread: !read } : message)))
      search.setResults((current) =>
        current.map((message) => (message.id === id ? { ...message, unread: !read } : message))
      )
      if (live) {
        void mail.messages
          .setRead([id], read)
          .then(() => setUnreadTick((tick) => tick + 1))
          .catch(() => undefined)
      }
    },
    [live]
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
      if (live) void mail.messages.setFlagged([id], next).catch(() => undefined)
    },
    [live]
  )

  // 搜索结果是跨文件夹的：永久删除与否要看这封邮件自己所在的文件夹，而不是列表当前选中的箱子。
  // MailDesk 本地「已删除」（role = trash）同口径。
  const inTrash = live
    ? (
        liveFolders.find((folder) => folder.id === (search.active ? selected?.folderId : folderId)) ??
        localFolders.find((folder) => folder.id === (search.active ? selected?.folderId : folderId))
      )?.role === "trash"
    : false

  // 一次性操作反馈的 state / showNotice 已在 useSyncFeed 之前声明（删除守卫提示要用）

  // 设置写库失败不能静默：用户看到开关动了，但下次启动回弹会像 bug
  useEffect(() => {
    if (saveError) showNotice("设置未能保存，请重试")
  }, [saveError, showNotice])

  const openAddAccount = useCallback(() => {
    setAccountEditingId(null)
    setAccountsOpen(true)
  }, [])

  const openEditAccount = useCallback((id: string) => {
    setAccountEditingId(id)
    setAccountsOpen(true)
  }, [])

  const removeAccount = useCallback(
    async () => {
      const account = accountToDelete
      if (!account) return
      setDeletingAccount(true)
      try {
        // 先拿这个账户的文件夹 id：删完就查不到，邮件页签与列表缓存都要按它清理
        const folderIds = await mail.folders
          .list(account.id)
          .then((list) => new Set(list.map((folder) => folder.id)))
          .catch(() => new Set<string>())
        await mail.accounts.remove(account.id)
        // 关掉属于这个账户的邮件页签，否则正文/星标操作会落到已删除的邮件上
        const tabIds = tabs.tabs.flatMap((tab) =>
          tab.kind === "mail" && folderIds.has(tab.message.folderId) ? [tab.message.id] : []
        )
        tabs.remove(tabIds)
        for (const folderId of folderIds) folderCacheRef.current.delete(`${account.id}|${folderId}`)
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
    },
    [accountToDelete, accounts, activeAccountId, showNotice, tabs.tabs, tabs.remove, search.clear]
  )

  // 「快速移动」子菜单：服务端文件夹直接列；MailDesk 本地文件夹用分组标题 + 纯名称，不再拼 “MailDesk / 名称”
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

  // 「标为垃圾邮件」的目标：当前就在垃圾箱时不显示这一项
  const junkFolderId = useMemo(() => {
    if (!live) return undefined
    const junk = liveFolders.find((folder) => folder.role === "junk")
    return junk && junk.id !== folderId ? junk.id : undefined
  }, [live, liveFolders, folderId])

  // 「复原」的目标：垃圾箱里的邮件一律移回收件箱
  const inboxFolderId = useMemo(
    () => liveFolders.find((folder) => folder.role === "inbox")?.id,
    [liveFolders]
  )

  // 菜单里的「移动到 / 删除」作用在整份选中集上：右键点的那行如果在多选里，
  // 就把整批带走（Foxmail 同款），否则只动这一行。只传单 id 会让 Ctrl+A 后
  // 从右键菜单删一次只掉一封，用户会当成批量删除失灵。
  const moveIds = useCallback(
    (ids: string[], targetFolderId: string) => {
      if (!live || ids.length === 0) return
      const idSet = new Set(ids)
      const toLocal = localFolders.some((folder) => folder.id === targetFolderId)
      if (toLocal) showNotice("正在移动到 MailDesk…", "neutral")
      void mail.messages
        .move(ids, targetFolderId)
        .then((result) => {
          if (result.failed > 0) showNotice("移动失败 · 服务器拒绝了其中 " + result.failed + " 封")
          if (result.moved === 0) return
          setItems((current) => current.filter((message) => !idSet.has(message.id)))
          search.setResults((current) => current.filter((message) => !idSet.has(message.id)))
          setSelectedId((current) => (current && idSet.has(current) ? null : current))
          setSelectedIds([])
          // 成功时不重取整箱：本地 filter 就是终态，重取只会让列表白闪一次。
          // 部分失败才回库兜底——IPC 只回计数，本地猜不出是哪几封。
          if (result.failed > 0) setRefreshTick((tick) => tick + 1)
          setFolderTick((tick) => tick + 1)
          setUnreadTick((tick) => tick + 1)
        })
        .catch((error) => showNotice("移动失败 · " + describeIpcError(error)))
    },
    [live, showNotice, localFolders]
  )

  const moveMessage = useCallback(
    (id: string, targetFolderId: string) => {
      const ids = selectedIds.length > 1 && selectedIds.includes(id) ? selectedIds : [id]
      moveIds(ids, targetFolderId)
    },
    [moveIds, selectedIds]
  )

  /** 右键「移动到… / 复制到…」：打开统一的目标文件夹弹窗 */
  const openTransfer = useCallback(
    (mode: "move" | "copy", ids: string[]) => {
      if (!live || ids.length === 0) return
      setTransfer({ mode, ids })
    },
    [live]
  )

  const confirmTransfer = useCallback(
    async (targetFolderId: string) => {
      if (!transfer) return false
      const idSet = new Set(transfer.ids)
      try {
        if (transfer.mode === "move") {
          const result = await mail.messages.move(transfer.ids, targetFolderId)
          if (result.moved > 0) {
            setItems((current) => current.filter((message) => !idSet.has(message.id)))
            search.setResults((current) => current.filter((message) => !idSet.has(message.id)))
            setSelectedId((current) => (current && idSet.has(current) ? null : current))
            setSelectedIds([])
          }
          if (result.failed > 0) setRefreshTick((tick) => tick + 1)
          showNotice(
            result.failed > 0
              ? `已移动 ${result.moved} 封，${result.failed} 封失败`
              : `已移动 ${result.moved} 封`,
            result.failed > 0 ? "error" : "neutral"
          )
        } else {
          const result = await mail.messages.copy(transfer.ids, targetFolderId)
          setRefreshTick((tick) => tick + 1)
          showNotice(
            result.failed > 0
              ? `已复制 ${result.copied} 封，${result.failed} 封失败`
              : `已复制 ${result.copied} 封`,
            result.failed > 0 ? "error" : "neutral"
          )
        }
        setFolderTick((tick) => tick + 1)
        setUnreadTick((tick) => tick + 1)
        setTransfer(null)
        return true
      } catch (error) {
        showNotice((transfer.mode === "move" ? "移动失败 · " : "复制失败 · ") + describeIpcError(error))
        return false
      }
    },
    [transfer, search, showNotice]
  )

  const restoreMessage = useCallback(
    (id: string) => {
      // MailDesk 本地「已删除」里的邮件复原到当前账户的归档文件夹（按需创建），其余一律回服务器收件箱
      const localTrashId = localFolders.find((folder) => folder.role === "trash")?.id
      if (folderId === localTrashId) {
        if (!activeAccountId) {
          showNotice("复原失败 · 找不到归档文件夹")
          return
        }
        void mail.folders
          .ensureArchive(activeAccountId)
          .then((folder) => {
            if (!folder) {
              showNotice("复原失败 · 找不到归档文件夹")
              return
            }
            setFolderTick((tick) => tick + 1)
            moveMessage(id, folder.id)
          })
          .catch((error) => showNotice("复原失败 · " + describeIpcError(error)))
        return
      }
      if (!inboxFolderId) {
        showNotice("复原失败 · 找不到收件箱")
        return
      }
      moveMessage(id, inboxFolderId)
    },
    [activeAccountId, folderId, localFolders, inboxFolderId, moveMessage, showNotice]
  )

  const deleteIds = useCallback(
    async (ids: string[]): Promise<void> => {
      if (!live || ids.length === 0) return
      // 垃圾箱里的「删除」= 永久删除（服务端 EXPUNGE），其余先移到垃圾箱
      const idSet = new Set(ids)
      try {
        const result = await mail.messages.remove(ids, inTrash)
        if (result.failed > 0) showNotice("删除失败 · 服务器拒绝了其中 " + result.failed + " 封")
        if (result.deleted === 0) return
        setItems((current) => current.filter((message) => !idSet.has(message.id)))
        search.setResults((current) => current.filter((message) => !idSet.has(message.id)))
        setSelectedId((current) => (current && idSet.has(current) ? null : current))
        setSelectedIds([])
        // 删掉的邮件如果开着标签页，一起关掉（否则会留下一个打开就报错的空标签）
        tabs.remove(idSet)
        // 同 moveMessage：全成功就不再重取，只有部分失败才回库对齐
        if (result.failed > 0) setRefreshTick((tick) => tick + 1)
        setFolderTick((tick) => tick + 1)
        setUnreadTick((tick) => tick + 1)
      } catch (error) {
        showNotice("删除失败 · " + describeIpcError(error))
      }
    },
    [live, inTrash, showNotice, tabs]
  )

  const deleteMessage = useCallback(
    (id: string) => {
      const ids = selectedIds.length > 1 && selectedIds.includes(id) ? selectedIds : [id]
      deleteIds(ids)
    },
    [deleteIds, selectedIds]
  )

  // Delete / Backspace：有选中就批量删（与单条删除同一条 IPC，仍是服务器先行）
  const deleteSelected = useCallback(() => {
    const ids = selectedIds.length > 0 ? selectedIds : selectedId ? [selectedId] : []
    deleteIds(ids)
  }, [deleteIds, selectedId, selectedIds])

  /** 侧栏「已删除」右键：先确认，再永久删除服务器与本地副本 */
  const requestEmptyTrash = useCallback(() => {
    const trash = liveFolders.find((folder) => folder.role === "trash")
    if (!trash) return
    setPurgeTarget({ label: "已删除", count: trash.totalCount, ids: null })
  }, [liveFolders])

  const emptyTrashNow = useCallback(async () => {
    if (!live) return
    const trash = liveFolders.find((folder) => folder.role === "trash")
    if (!trash) return
    try {
      const list = await mail.messages.list(trash.id)
      if (list.length === 0) {
        showNotice("已删除是空的", "neutral")
        return
      }
      const ids = list.map((item) => item.id)
      const result = await mail.messages.remove(ids, true)
      const idSet = new Set(ids)
      // 开着标签页的邮件一起关掉，避免留下点开就报错的白标签
      tabs.remove(idSet)
      folderCacheRef.current.delete(`${activeAccountId ?? ""}|${trash.id}`)
      if (folderId === trash.id) {
        setItems([])
        setSelectedId(null)
        setSelectedIds([])
      }
      setRefreshTick((tick) => tick + 1)
      setFolderTick((tick) => tick + 1)
      setUnreadTick((tick) => tick + 1)
      showNotice(
        result.failed > 0
          ? `已清空 ${result.deleted} 封，${result.failed} 封被服务器拒绝`
          : `已清空已删除（${result.deleted} 封）`,
        result.failed > 0 ? "error" : "neutral"
      )
    } catch (error) {
      showNotice("清空失败 · " + describeIpcError(error))
    }
  }, [live, liveFolders, folderId, activeAccountId, tabs, showNotice])

  /** MailDesk 本地「已删除」右键：先确认，再永久删除其中的本地邮件 */
  const requestEmptyLocalTrash = useCallback(
    async (id: string) => {
      try {
        const list = await mail.messages.list(id)
        if (list.length === 0) {
          showNotice("已删除是空的", "neutral")
          return
        }
        setPurgeTarget({ label: "已删除", count: list.length, ids: list.map((item) => item.id) })
      } catch (error) {
        showNotice("读取已删除失败 · " + describeIpcError(error))
      }
    },
    [showNotice]
  )

  /** 分组右键「永久删除组内全部邮件」：先确认，再走同一条永久删除 */
  const requestPurgeMany = useCallback(
    (ids: string[], label: string) => {
      if (!live || ids.length === 0) return
      setPurgeTarget({ label, count: ids.length, ids })
    },
    [live]
  )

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
      if (!live) return
      try {
        const result = await mail.folders.markRead(id)
        const patch = (list: Message[]) =>
          list.map((message) => (message.folderId === id && message.unread ? { ...message, unread: false } : message))
        setItems(patch)
        search.setResults(patch)
        setUnreadCounts((current) => ({ ...current, [id]: 0 }))
        setRefreshTick((tick) => tick + 1)
        setUnreadTick((tick) => tick + 1)
        showNotice(
          result.updated > 0 ? `已将 ${result.updated} 封标为已读` : "这个文件夹没有未读邮件",
          "neutral"
        )
      } catch (error) {
        showNotice("标记已读失败 · " + describeIpcError(error))
      }
    },
    [live, search, showNotice]
  )

  /** 文件夹右键「清空文件夹」：先弹确认，再把邮件移到「已删除」（服务端与 MailDesk 本地通用） */
  const requestEmptyFolder = useCallback(
    (id: string) => {
      const folder =
        liveFolders.find((item) => item.id === id) ?? localFolders.find((item) => item.id === id)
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
      const result = await mail.folders.trashAll(target.id)
      folderCacheRef.current.delete(`${activeAccountId ?? ""}|${target.id}`)
      if (folderId === target.id) {
        setItems([])
        setSelectedId(null)
        setSelectedIds([])
      }
      setRefreshTick((tick) => tick + 1)
      setFolderTick((tick) => tick + 1)
      setUnreadTick((tick) => tick + 1)
      showNotice(
        result.failed > 0
          ? `已移动 ${result.moved} 封到已删除，${result.failed} 封失败`
          : `已将「${target.label}」中的 ${result.moved} 封移到已删除`,
        result.failed > 0 ? "error" : "neutral"
      )
      return result
    },
    [activeAccountId, folderId, showNotice]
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
        const result = await mail.folders.empty(id)
        const openIds = tabs.tabs.flatMap((tab) =>
          tab.kind === "mail" && tab.message.folderId === id ? [tab.message.id] : []
        )
        tabs.remove(openIds)
        // 部分失败时保留列表，交给刷新从库里读回剩余行，避免「先空一下又回来」
        if (result.failed === 0) {
          folderCacheRef.current.delete(`${activeAccountId ?? ""}|${id}`)
          if (folderId === id) {
            setItems([])
            setSelectedId(null)
            setSelectedIds([])
          }
        }
        setRefreshTick((tick) => tick + 1)
        setFolderTick((tick) => tick + 1)
        setUnreadTick((tick) => tick + 1)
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
    [tabs, activeAccountId, folderId, showNotice]
  )

  /** 邮箱管理里的本地文件夹删除：主进程分批清库 + 清缓存，不再由渲染层取全量 id */
  const emptyLocalFolderFromManager = useCallback(
    async (id: string, label: string) => {
      try {
        const result = await mail.folders.emptyLocal(id)
        const openIds = tabs.tabs.flatMap((tab) =>
          tab.kind === "mail" && tab.message.folderId === id ? [tab.message.id] : []
        )
        tabs.remove(openIds)
        folderCacheRef.current.delete(`${activeAccountId ?? ""}|${id}`)
        if (folderId === id) {
          setItems([])
          setSelectedId(null)
          setSelectedIds([])
        }
        setRefreshTick((tick) => tick + 1)
        setFolderTick((tick) => tick + 1)
        setUnreadTick((tick) => tick + 1)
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
    [tabs, activeAccountId, folderId, showNotice]
  )

  /** 组头右键：把一组邮件整体标已读 / 未读（乐观更新 + 回读未读角标） */
  const setReadMany = useCallback(
    (ids: string[], read: boolean) => {
      if (!live || ids.length === 0) return
      const idSet = new Set(ids)
      const patch = (list: Message[]) =>
        list.map((message) => (idSet.has(message.id) ? { ...message, unread: !read } : message))
      setItems(patch)
      search.setResults(patch)
      void mail.messages
        .setRead(ids, read)
        .then(() => setUnreadTick((tick) => tick + 1))
        .catch((error) => showNotice("标记已读失败 · " + describeIpcError(error)))
    },
    [live, search, showNotice]
  )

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
    [markRead, selectedId, selectedIds, visible]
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
    // 乐观清掉当前箱角标；搜索态是跨文件夹的，等 unreadTick 回读
    if (!search.active) setUnreadCounts((current) => ({ ...current, [folderId]: 0 }))
    if (live) {
      void mail.messages
        .setRead(ids, true)
        .then(() => setUnreadTick((tick) => tick + 1))
        .catch(() => undefined)
    }
  }, [baseMessages, live, search.active, folderId])

  // Ctrl+A：选中整个当前文件夹（不受过滤页签限制），并切回「全部」让每一行都可见地变蓝
  const selectAll = useCallback(() => {
    if (baseMessages.length === 0) return
    setSelectedIds(baseMessages.map((message) => message.id))
    setSelectedId((current) =>
      current && baseMessages.some((message) => message.id === current) ? current : baseMessages[0].id
    )
  }, [baseMessages])

  // 键盘移动不自动已读，停留 1.5s 才回写（PRD FR-03.4）；多选态（Ctrl+A/Ctrl+点击）不触发。
  // 自动已读只对「这一次选中的邮件」生效一次：右键「标为未读」会把 unread 翻回 true，
  // 不能让同一个 selectedId 再触发一轮，否则用户刚标的未读 1.5s 后又被改回已读（实测反馈）。
  useEffect(() => {
    if (!selectedId) {
      autoReadRef.current = null
      return
    }
    if (autoReadRef.current === selectedId) return
    // 这一次选中只处理一次：选中时是已读（哪怕之后右键标为未读）都不再排自动已读，
    // 否则「标为未读」会被 1.5s 后的定时器立刻改回已读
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
  }, [selectedId, selectedIds.length, selected?.unread, markRead, autoRead])

  const moveSelection = useCallback(
    (delta: number) => {
      if (visible.length === 0) return
      const index = visible.findIndex((message) => message.id === selectedId)
      const nextIndex = Math.min(Math.max(index === -1 ? 0 : index + delta, 0), visible.length - 1)
      const nextId = visible[nextIndex].id
      setSelectedId(nextId)
      setSelectedIds([nextId])
    },
    [visible, selectedId]
  )

  const runSync = useCallback(() => {
    // 演示数据没有账户，也没有可达的引擎，点「同步」不做假状态动画
    if (!live) return
    void mail.sync.now(activeAccountId ?? undefined).catch(() => undefined)
  }, [live, activeAccountId])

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

  // 列表类快捷键只在文件夹页签生效；Ctrl+K / Ctrl+R / Ctrl+, 等全局命令不受影响（2026-12-03）
  // 返回 false 表示这一层不消费：钩子不会 preventDefault，原生滚动 / 正文全选等仍然可用
  const ifList = (action: () => void) => (): boolean => {
    if (tabs.activeId !== "folder") return false
    action()
    return true
  }

  // Ctrl+Tab / Ctrl+W 管页签：顺序是「当前文件夹 → 各邮件页签 / 附件页签」
  const cycleTab = (offset: number) => {
    const ids = [
      "folder",
      ...tabs.tabs.map((tab) =>
        tab.kind === "mail"
          ? tab.message.id
          : tab.kind === "attachments"
            ? ATTACHMENTS_TAB_ID
            : SYNC_TAB_ID
      )
    ]
    const index = ids.indexOf(tabs.activeId)
    const next = ids[(index + offset + ids.length) % ids.length]
    if (next) tabs.activate(next)
  }

  useHotkeys(
    {
      j: ifList(() => moveSelection(1)),
      arrowdown: ifList(() => moveSelection(1)),
      k: ifList(() => moveSelection(-1)),
      arrowup: ifList(() => moveSelection(-1)),
      enter: ifList(() => selectedId && markRead(selectedId)),
      u: ifList(() => selectedId && markRead(selectedId, false)),
      s: ifList(() => selectedId && toggleStar(selectedId)),
      // 阅读器「适配宽度」：全局开关，阅读器与邮件页签共用（2026-12-04）
      f: () => {
        setFitWidth((value) => !value)
        // 键盘按键会让 Chrome 把当前焦点切到键盘模态，列表容器随即亮出 focus-visible 描边；
        // 适配宽度是阅读动作，不把焦点留在列表上（2026-12-04）
        const active = document.activeElement as HTMLElement | null
        if (active?.closest("[data-maildesk-list]")) active.blur()
      },
      "shift+u": ifList(() => markAllRead()),
      delete: ifList(() => deleteSelected()),
      // Ctrl+A 只在已有选中时全选整箱（没有选中时什么也不做，但要吃掉浏览器的「全选文本」）
      "ctrl+a": ifList(() => selectAll()),
      "/": () => search.focus(),
      "?": () => setShortcutsOpen(true),
      "shift+?": () => setShortcutsOpen(true),
      "ctrl+k": () => search.focus(),
      "ctrl+r": () => runSync(),
      "ctrl+,": () => setSettingsOpen(true),
      "ctrl+tab": () => cycleTab(1),
      "ctrl+shift+tab": () => cycleTab(-1),
      "ctrl+w": () => {
        if (tabs.activeId === "folder") return
        // 同页签 ×：只关页签，不动文件夹页签的列表选中项
        tabs.close(tabs.activeId)
      },
      // 垃圾箱里 Delete 是永久删除，其余是移到垃圾箱；没有确认弹窗，靠回收站兜底
      backspace: ifList(() => deleteSelected()),
      escape: () => {
        // Esc 先退出多选，再清搜索 / 关设置（避免多选时按 Esc 只清掉搜索看不出来）
        if (selectedIds.length > 1) {
          setSelectedIds([])
          return
        }
        search.setQuery("")
        setSettingsOpen(false)
      }
    },
    !anyDialogOpen
  )

  // 同步状态文案自己走时（SyncStatusLabel 内部定时器），App 不再为「N 分钟前」整棵树重渲染
  const syncing = syncState === "connecting" || syncState === "selecting" || syncState === "fetching"
  const folderLabelOfPath = useCallback(
    (path: string) => {
      const folder = liveFolders.find((item) => item.path === path)
      return (folder && navList.find((item) => item.id === folder.id)?.label) || path
    },
    [liveFolders, navList]
  )
  // 没有账户时先判 live：账户删光后 lastSyncAt 可能还是上一轮的值，不能显示「已同步」。
  // 这里必须 useMemo：MessageList 是 memo 组件，syncHint 每次新建元素会让它一直重渲染
  const syncLabel = useMemo(
    () => (
      <SyncStatusLabel
        live={live}
        state={syncState}
        error={syncError}
        startedAt={syncStartedAt}
        progress={syncProgress}
        bodies={bodyProgress}
        backfill={backfill}
        lastSyncAt={lastSyncAt}
        folderLabelOf={folderLabelOfPath}
      />
    ),
    [live, syncState, syncError, syncStartedAt, syncProgress, bodyProgress, backfill, lastSyncAt, folderLabelOfPath]
  )

  // 首次同步卡片停在当前账户列表顶部；ready 后事件把进度清空，卡片自动消失
  const firstSyncBanner = useMemo(
    () =>
      live && firstSyncProgress ? (
        <FirstSyncCard
          progress={firstSyncProgress}
          onOpenSync={() => tabs.openSync()}
          onPause={() => {
            if (activeAccountId) void mail.sync.pauseFirstSync(activeAccountId).catch(() => undefined)
          }}
          onResume={() => {
            if (activeAccountId) void mail.sync.resumeFirstSync(activeAccountId).catch(() => undefined)
          }}
          onRetry={() => {
            if (activeAccountId) void mail.sync.reconnect(activeAccountId).catch(() => undefined)
          }}
          onEditAccount={() => {
            if (activeAccountId) openEditAccount(activeAccountId)
          }}
        />
      ) : null,
    [live, firstSyncProgress, activeAccountId, tabs.openSync, openEditAccount]
  )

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
  }, [peek.close])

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
    [items, search.results]
  )

  // 页签切换/关闭只动页签自己：不能改列表的选中项，否则切回文件夹页签时
  // 原来选中/在读的那封就被页签里的邮件顶掉了（2026-12-04 用户要求记住切换前的状态）
  const closeTab = useCallback(
    (id: string) => {
      tabs.close(id)
    },
    [tabs.close]
  )

  const activateTab = useCallback((id: string) => {
    tabs.activate(id)
  }, [])

  const closeAllTabs = useCallback(() => {
    tabs.closeAll()
  }, [tabs.closeAll])

  /** 附件管理页「打开所属邮件」：按 id 取摘要（不读正文），直接开邮件页签。 */
  const openMessageById = useCallback(
    async (id: string) => {
      try {
        const summary = await mail.messages.summary(id)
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
    [tabs, showNotice]
  )

  // 点托盘通知：打开对应邮件页签（不改变当前列表位置，附件页等入口也走同一个函数）
  useEffect(() => mail.notify.onOpen((id) => void openMessageById(id)), [openMessageById])

  // 换文件夹 / 进搜索 / 切标签页时回到「文件夹」页签：这几个动作都是导航，不该停在某封邮件的正文里
  useEffect(() => {
    tabs.reset()
  }, [folderId, search.active, activeLabel, tabs.reset])

  // 列表滚动位置只对「同一个列表」有效：换箱 / 换搜索时清零，避免把上一箱的位置带到新列表上
  // （在 render 期比这里做，MessageList 才能在同一次渲染里拿到正确的 initialScrollTop）
  const listKey = `${folderId}|${activeLabel ?? ""}|${search.active ? "search" : "folder"}`
  const listKeyRef = useRef(listKey)
  if (listKeyRef.current !== listKey) {
    listKeyRef.current = listKey
    listScrollRef.current = 0
  }

  // 列表栏与邮件标签共用同一个阅读器：邮件标签模式下让正文独占整块画布，
  // 并把 900px 版心放开（宽版正文），换来的才是「双击真的看到更多宽度」
  const selfAccount = accounts.find((item) => item.id === activeAccountId) ?? null
  // 从设置里打开的子弹层（账户 / 同步状态 / 选择文件夹）：关闭后回到设置，
  // 而不是让用户重新点一次设置（2026-11-28 用户反馈）
  const returnToSettings = useRef(false)
  const openFromSettings = (open: () => void) => {
    returnToSettings.current = true
    setSettingsOpen(false)
    open()
  }
  const closeChildDialog = (setOpen: (open: boolean) => void) => (open: boolean) => {
    setOpen(open)
    if (!open && returnToSettings.current) {
      returnToSettings.current = false
      setSettingsOpen(true)
    }
  }
  // 阅读器（memo）依赖的回调必须引用稳定，否则 memo 形同虚设（2026-12-07）
  const toggleFitWidth = useCallback(() => setFitWidth((value) => !value), [setFitWidth])
  const retryBody = useCallback(() => setBodyRetry((tick) => tick + 1), [])
  const rememberReaderScroll = useCallback((id: string, top: number) => {
    readerScrollRef.current.set(id, top)
  }, [])
  const markUnread = useCallback((id: string) => markRead(id, false), [markRead])
  // MessageList 是 memo 组件：这几个内联箭头必须换成稳定引用，否则 memo 每次都失效
  const clearSelection = useCallback(() => setSelectedIds([]), [])
  const contextSelect = useCallback((id: string) => {
    setSelectedId(id)
    setSelectedIds((current) => (current.includes(id) ? current : [id]))
  }, [])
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
    [markRead, search.setQuery]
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

  const docTabs = [
    { id: "folder", label: folderTabLabel, title: folderTabLabel, closable: false, kind: "folder" as const },
    ...tabs.tabs.map((tab) =>
      tab.kind === "attachments"
        ? { id: "attachments", label: "附件管理", title: "附件管理", closable: true, kind: "attachments" as const }
        : tab.kind === "sync"
          ? { id: SYNC_TAB_ID, label: "同步状态", title: "同步状态", closable: true, kind: "sync" as const }
          : {
              id: tab.message.id,
              label: tab.message.subject || "(无主题)",
              title: tab.message.subject,
              closable: true,
              kind: "mail" as const
            }
    )
  ]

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
        onDensityChange={setDensity}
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
        {/* 画布左上圆角的缺口：不要直接透出 `.app-backdrop`——它是未叠材质的原色，
            和紧邻的侧栏 / 标题栏（都叠了一层 `mac-material-sidebar`）会有可见色差。
            这里只在圆角处补一块同材质的小方块，让缺口与侧栏同色（2026-12-14 用户反馈）。 */}
        {collapsed ? null : (
          <div
            aria-hidden
            className="pointer-events-none absolute top-0 z-0 size-3 mac-material-sidebar"
            style={{ left: SIDEBAR_WIDTH }}
          />
        )}
        {/* 侧栏 = gap（只占位）+ 绝对定位面板（2026-11-27，对齐 shadcn Peek & Pin / OpenCode）：
            · peek 时 gap 保持 0、面板用 transform 滑入 → 画布一帧都不动；
            · 停靠/收起时动的是 gap 的宽度 → 画布右移/左移；
            · 面板始终是同一个 Sidebar 实例，不卸载，文件夹折叠状态与滚动位置都不会丢。 */}
        <div
          aria-hidden="true"
          className="shrink-0 transition-[width] duration-200 ease-out motion-reduce:transition-none"
          style={{ width: collapsed ? 0 : SIDEBAR_WIDTH }}
        />
        <div
          className={cn(
            // 容器必须透明：`bg-background` 会成为侧栏材质 backdrop-filter 的最近背景，
            // 把侧栏糊成一块实色、与标题栏（直接采样 .app-backdrop）产生色差（2026-12-07 实测）。
            // 透明后侧栏与标题栏同源，抽屉态还能透出被遮住的内容，更像毛玻璃。
            "absolute inset-y-0 left-0 z-30 w-[220px] overflow-hidden",
            "transition-transform duration-200 ease-out motion-reduce:transition-none",
            collapsed && !peek.peeking ? "-translate-x-full pointer-events-none" : "translate-x-0",
            // 浮层态不再加 box-shadow：阴影上缘会和标题栏的 `border-b` 叠成双线（2026-12-07 用户两次反馈），
            // 抽屉只用右侧那 1px 描边表达浮起，边界干净。
            collapsed && peek.peeking && "shadow-none"
          )}
          inert={collapsed && !peek.peeking}
          onMouseEnter={peek.cancel}
          onMouseLeave={peek.closeSoon}
        >
          <Sidebar
            accountEmail={selfAccount?.email}
            onOpenSettings={() => setSettingsOpen(true)}
            folders={navList}
            folderId={folderId}
            activeLabel={activeLabel}
            unreadOf={(id) => {
              if (!live) {
                return items.filter((message) => message.folderId === id && message.unread).length
              }
              // 一律读库里的统计：选中态不再回退到「已加载那一页」，切换文件夹也不会闪旧数字
              return unreadCounts[id] ?? 0
            }}
            totalOf={(id) => {
              if (!live) return items.filter((message) => message.folderId === id).length
              return (
                liveFolders.find((folder) => folder.id === id)?.totalCount ??
                localFolders.find((folder) => folder.id === id)?.totalCount ??
                0
              )
            }}
            countModeOf={(id) => folderCountModes[id] ?? "unread"}
            onSetCountMode={(id, mode) =>
              setFolderCountModes((current) => {
                const next = { ...current }
                // 未读数是默认口径，不占存储
                if (mode === "unread") delete next[id]
                else next[id] = mode
                return next
              })
            }
            onSelectFolder={(id) => {
              switchFolder(id)
              // 抽屉式侧栏里选完箱子就收回去，别挡着列表（2026-11-27）
              if (collapsed) peek.close()
            }}
            onManageFolders={() => setFolderPickerOpen(true)}
            onMarkAllRead={(id) => void markFolderRead(id)}
            onEmptyFolder={requestEmptyFolder}
            onReorderFolders={(ids) => {
              // 先乐观更新本地顺序（和写库用同一套 100+index），松手即落位，不等 IPC 回来；
              // 写库失败再拉一次真实顺序把它纠正回来
              setLiveFolders((current) =>
                current.map((folder) => {
                  const index = ids.indexOf(folder.id)
                  return index >= 0 ? { ...folder, sortOrder: 100 + index } : folder
                })
              )
              void mail.folders
                .reorder(ids)
                .then(() => setFolderTick((tick) => tick + 1))
                .catch((error) => {
                  showNotice("排序保存失败 · " + describeIpcError(error))
                  setFolderTick((tick) => tick + 1)
                })
            }}
            onManageMailbox={() => setMailboxOpen(true)}
            onOpenArchive={() => setArchiveOpen(true)}
            attachmentsActive={tabs.activeId === "attachments"}
            onOpenAttachments={() => {
              tabs.openAttachments()
              if (collapsed) peek.close()
            }}
            localFolders={sidebarLocalFolders}
            onCreateLocalFolder={() => setNewLocalFolderOpen(true)}
            onRenameLocalFolder={(folder) => setLocalFolderAction({ mode: "rename", folder })}
            onDeleteLocalFolder={(folder) => setLocalFolderAction({ mode: "delete", folder })}
            onEmptyLocalTrash={(id) => void requestEmptyLocalTrash(id)}
            onSelectLabel={(label) => {
              setActiveLabel((current) => (current === label ? null : label))
              search.setQuery("")
              setSelectedId(null)
              if (collapsed) peek.close()
            }}
            showLabels={!live}
            trashFolderId={liveFolders.find((folder) => folder.role === "trash")?.id}
            trashCount={
              liveFolders.find((folder) => folder.role === "trash")?.totalCount ?? 0
            }
            onEmptyTrash={requestEmptyTrash}
            syncing={syncing}
            syncLabel={syncLabel}
            syncFailed={syncState === "error"}
            onSync={runSync}
            onOpenSyncStatus={() => {
              tabs.openSync()
              if (collapsed) peek.close()
            }}
          />
          {/* 浮层态的描边（2026-11-27）：右边把抽屉和列表分开。
              上边不再自己画线——折叠态标题栏已经有 `border-b`，两条 1px 会叠成双线（2026-12-07 用户反馈）。
              必须用绝对定位的 1px 线而不是 border——border 会占掉面板内侧 1px，从「抽屉」停靠成「展开」时
              这条边框消失，侧栏内容会突然上/右移 1px，看起来就是抖一下（用户实测反馈）。 */}
          {collapsed && peek.peeking && (
            <div className="pointer-events-none absolute inset-y-0 right-0 w-px bg-border" />
          )}
        </div>
        {/* 画布区（列表 + 阅读器）：文档页签已合并进标题栏，白卡从标题栏下方开始，
            不再画上 / 左框线（2026-12-07 用户要求），只保留侧栏展开时的左上圆角。 */}
        <div
          className={cn(
            "relative z-10 flex min-w-0 flex-1 flex-col overflow-hidden bg-card",
            collapsed ? "rounded-none" : "rounded-tl-lg"
          )}
        >
          {attachmentsMounted ? (
            <div className={cn("flex min-h-0 flex-1 flex-col", !attachmentsActive && "hidden")}>
              <Suspense fallback={null}>
                <AttachmentsPage
                  active={attachmentsActive}
                  accounts={accounts}
                  folders={attachmentFolders}
                  query={attachmentQuery}
                  onQueryChange={setAttachmentQuery}
                  onOpenMessage={openMessageById}
                />
              </Suspense>
            </div>
          ) : null}
          {tabs.syncOpen ? (
            <div className={cn("flex min-h-0 flex-1 flex-col", !syncActive && "hidden")}>
              <Suspense fallback={null}>
                <SyncStatusPage active={syncActive} />
              </Suspense>
            </div>
          ) : null}
          {attachmentsActive || syncActive ? null : (
            <ViewTransition
              key={tabs.activeId}
              enter="tab-switch-in"
              exit="tab-switch-out"
              default="none"
            >
              {activeMessage ? (
                <div className="flex min-h-0 flex-1">{readerFor(activeMessage, true)}</div>
              ) : (
                <div className="flex min-h-0 flex-1">
              <MemoMessageList
                folderId={folderId}
                messages={visible}
                searching={search.active}
                searchBusy={search.searching}
                searchScopeLabel={search.scopeLabel}
                searchTotal={search.total}
                onExpandSearch={search.expand}
                resetKey={search.active ? search.query + "|" + search.scope : undefined}
                folderNameOf={search.active ? folderLabelOf : undefined}
                highlightQuery={search.active ? search.query.trim() : undefined}
                highlightScope={search.active ? search.scope : undefined}
                syncing={syncing}
                syncHint={syncLabel}
                banner={firstSyncBanner}
                noAccounts={!live}
                selectedId={selectedId}
                selectedIds={selectedIds}
                onClearSelection={clearSelection}
                onSelect={select}
                onOpenTab={openMessageTab}
                onToggleStar={toggleStar}
                onContextSelect={contextSelect}
                onSetRead={markRead}
                onMarkAllRead={markAllRead}
                onSetReadMany={setReadMany}
                onRequestTransfer={openTransfer}
                onDeleteMany={deleteManyFromList}
                onRequestPurge={requestPurgeMany}
                onMove={moveMessage}
                onDelete={deleteMessage}
                permanentDelete={inTrash === true}
                onRestore={inTrash ? restoreMessage : undefined}
                junkFolderId={junkFolderId}
                density={density}
                standardThreeLines={standardThreeLines}
                groupHeadersNonCompact={groupHeadersNonCompact}
                stickyGroupHeaders={stickyGroupHeaders}
                showTimeNonCompact={showTimeNonCompact}
                loading={loading}
                width={listWidth}
                paneRef={listPaneRef}
                initialScrollTop={listScrollRef.current}
                onScrollOffset={rememberListScroll}
              />
              {/* 1px 分隔线本身就是拖拽把手：5px 命中区，跨在两栏边界上 */}
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label="拖动调整列表宽度"
                title="拖动调整列表宽度，双击复位"
                onPointerDown={startResize}
                onDoubleClick={resetListWidth}
                className="group relative z-10 -ml-[2px] mr-[-3px] w-[5px] shrink-0 cursor-col-resize"
              >
                {/* 线固定落在整数像素上（left:2px），不能用 -translate-x-1/2，否则半像素会被抗锯齿成 2px */}
                <span
                  className={cn(
                    "list-divider absolute inset-y-0 left-[2px] w-px transition-colors",
                    "bg-table-line group-hover:bg-primary/70"
                  )}
                />
              </div>
              {readerFor(selected)}
                </div>
              )}
            </ViewTransition>
          )}
        </div>
      </div>

      <Toaster limit={4} />

      <Deferred open={settingsOpen}>
      <SettingsDialog
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        density={density}
        onDensityChange={setDensity}
        fontSize={fontSize}
        onFontSizeChange={setFontSize}
        pageSize={pageSize}
        onPageSizeChange={setPageSize}
        standardThreeLines={standardThreeLines}
        onStandardThreeLinesChange={setStandardThreeLines}
        groupHeadersNonCompact={groupHeadersNonCompact}
        onGroupHeadersNonCompactChange={setGroupHeadersNonCompact}
        stickyGroupHeaders={stickyGroupHeaders}
        onStickyGroupHeadersChange={setStickyGroupHeaders}
        showTimeNonCompact={showTimeNonCompact}
        onShowTimeNonCompactChange={setShowTimeNonCompact}
        folderCountModes={folderCountModes}
        onFolderCountModesChange={setFolderCountModes}
        closeToTray={closeToTray}
        onCloseToTrayChange={setCloseToTray}
        windowRoundedCorners={windowRoundedCorners}
        onWindowRoundedCornersChange={setWindowRoundedCorners}
        attachmentPrefetch={attachmentPrefetch}
        onAttachmentPrefetchChange={setAttachmentPrefetch}
        attachmentPrefetchMaxMb={attachmentPrefetchMaxMb}
        onAttachmentPrefetchMaxMbChange={setAttachmentPrefetchMaxMb}
        bodyConcurrency={bodyConcurrency}
        onBodyConcurrencyChange={setBodyConcurrency}
        bodyPrefetchDays={bodyPrefetchDays}
        onBodyPrefetchDaysChange={setBodyPrefetchDays}
        remoteImages={remoteImages}
        onRemoteImagesChange={setRemoteImages}
        autoRead={autoRead}
        onAutoReadChange={setAutoRead}
        theme={theme}
        onThemeChange={setTheme}
        darkHtmlBody={darkHtmlBody}
        onDarkHtmlBodyChange={setDarkHtmlBody}
        accounts={accounts}
        activeAccountId={activeAccountId}
        version={version}
        onAddAccount={() => openFromSettings(openAddAccount)}
        onOpenSyncStatus={() => {
          // 同步状态现在是页签，不是子弹层：关掉设置后直接打开页签，不再走「关闭后回到设置」
          returnToSettings.current = false
          setSettingsOpen(false)
          tabs.openSync()
        }}
        onOpenFolderPicker={() => openFromSettings(() => setFolderPickerOpen(true))}
        onOpenLogs={() => {
          void mail.app
            .openLogFolder()
            .then((ok) => {
              if (!ok) showNotice("没有找到日志文件")
            })
            .catch(() => showNotice("打开日志文件夹失败"))
        }}
        onOpenShortcuts={() => openFromSettings(() => setShortcutsOpen(true))}
      />
      </Deferred>

      <EmptyFolderDialog
        target={emptyTarget}
        busy={emptying}
        onCancel={() => setEmptyTarget(null)}
        onConfirm={() => void performEmptyFolder()}
      />

      <PurgeDialog
        target={purgeTarget}
        busy={purging}
        onCancel={() => setPurgeTarget(null)}
        onConfirm={() => void performPurge()}
      />

      <DeleteAccountDialog
        email={accountToDelete?.email ?? null}
        busy={deletingAccount}
        onCancel={() => setAccountToDelete(null)}
        onConfirm={() => void removeAccount()}
      />

      <Deferred open={mailboxOpen}>
      <MailboxManageDialog
        open={mailboxOpen}
        accountId={activeAccountId}
        accountEmail={selfAccount?.email}
        folders={liveFolders}
        localFolders={localFolders}
        onClose={() => setMailboxOpen(false)}
        onEmptyFolder={emptyFolderFromManager}
        onEmptyLocalFolder={emptyLocalFolderFromManager}
      />
      </Deferred>

      <Deferred open={archiveOpen}>
      <ArchiveDialog
        open={archiveOpen}
        accountId={activeAccountId}
        accountEmail={selfAccount?.email}
        onClose={() => setArchiveOpen(false)}
        onArchived={() => {
          folderCacheRef.current.delete(`${activeAccountId ?? ""}|${folderId}`)
          setRefreshTick((tick) => tick + 1)
          setFolderTick((tick) => tick + 1)
          setUnreadTick((tick) => tick + 1)
        }}
      />
      </Deferred>

      <NewFolderDialog
        open={newLocalFolderOpen}
        onClose={() => setNewLocalFolderOpen(false)}
        onCreated={() => setFolderTick((tick) => tick + 1)}
      />

      <LocalFolderDialog
        action={localFolderAction}
        onClose={() => setLocalFolderAction(null)}
        onDone={(done) => {
          setFolderTick((tick) => tick + 1)
          if (done.mode !== "delete") return
          // 删文件夹要关掉其中邮件的页签、清缓存；当前正停在这个文件夹就落回本地收件箱
          const ids = tabs.tabs.flatMap((tab) =>
            tab.kind === "mail" && tab.message.folderId === done.folder.id ? [tab.message.id] : []
          )
          tabs.remove(ids)
          folderCacheRef.current.delete(`${activeAccountId ?? ""}|${done.folder.id}`)
          if (folderId === done.folder.id) {
            setItems([])
            setSelectedId(null)
            setSelectedIds([])
            const rest = localFolders.filter((folder) => folder.id !== done.folder.id)
            const fallback =
              rest.find((folder) => folder.archiveAccountId === activeAccountId) ??
              rest.find((folder) => folder.role === "trash") ??
              rest[0]
            if (fallback) setFolderId(fallback.id)
            else if (inboxFolderId) setFolderId(inboxFolderId)
          }
          showNotice(`已删除「${done.folder.name}」`, "neutral")
        }}
      />

      <TransferDialog
        request={transfer}
        accountEmail={selfAccount?.email}
        serverFolders={navList}
        localFolders={localFolders}
        currentFolderId={folderId}
        onClose={() => setTransfer(null)}
        onConfirm={confirmTransfer}
      />

      <AccountDialog
        open={accountsOpen || onboarding}
        required={onboarding}
        onOpenChange={closeChildDialog(setAccountsOpen)}
        accounts={accounts}
        editingId={accountEditingId}
        onChanged={(next, createdId) => {
          setAccounts(next)
          setOnboarding(false)
          if (createdId) {
            // 新账户保存后立刻切过去：停在旧账户上会看不到首轮同步，像「没连上」
            switchAccount(createdId)
            showNotice("账户已添加，正在后台同步", "neutral")
            return
          }
          setActiveAccountId((current) =>
            current && next.some((item) => item.id === current) ? current : next[0]?.id ?? null
          )
        }}
      />

      <Deferred open={shortcutsOpen}>
        <ShortcutDialog open={shortcutsOpen} onOpenChange={closeChildDialog(setShortcutsOpen)} />
      </Deferred>

      <FolderPickerDialog
        open={folderPickerOpen}
        onOpenChange={closeChildDialog(setFolderPickerOpen)}
        accountId={activeAccountId}
        onSaved={() => setFolderTick((tick) => tick + 1)}
      />
    </div>
  )
}