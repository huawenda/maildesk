import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import type { CSSProperties, PointerEvent as ReactPointerEvent, ReactNode } from "react"
import { useVirtualizer } from "@tanstack/react-virtual"
import {
  ArrowSquareOut,
  CaretDown,
  CaretUp,
  Check,
  CloudArrowDown,
  DownloadSimple,
  FileArchive,
  FileImage,
  FileText,
  FileXls,
  FolderOpen,
  Paperclip,
  Trash,
  X
} from "@phosphor-icons/react"
import type {
  Account,
  AttachmentBatchItem,
  AttachmentBatchState,
  AttachmentListItem,
  AttachmentStateEvent
} from "@shared/types"
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Empty, EmptyContent, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Spinner } from "@/components/ui/spinner"
import { Tip } from "@/components/ui/tooltip"
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from "@/components/ui/context-menu"
import { useAttachments, type AttachmentProgressView, type AttachmentSort } from "@/hooks/use-attachments"
import { attachmentDisplayStatus } from "@/lib/attachment-status"
import {
  pruneSelection,
  selectAll,
  selectOnly,
  selectRange,
  toggleSelection
} from "@/lib/attachment-selection"
import { isTypingTarget, normalizeHotkey } from "@/lib/hotkeys"
import { attachmentKind } from "@/lib/live"
import { formatSize } from "@/lib/format"
import { mail } from "@/lib/ipc"
import { reportError } from "@/lib/report-error"
import { cn } from "@/lib/utils"

const ROW_HEIGHT = 32

const attachmentIcons = {
  image: FileImage,
  pdf: FileText,
  doc: FileText,
  sheet: FileXls,
  zip: FileArchive,
  other: FileText
} as const

/** 表头与行共用的水平布局：文件名吃剩余空间，其余列固定宽度（可拖列分隔线调整）。
 *  列之间不留 gap —— 分隔线与把手压在同一个像素位置上（与邮件列表紧凑表头一致）。 */
const ROW_LAYOUT = "flex items-center px-4"

/* 文件名占剩余宽度，其余列可拖动列分隔线调整（持久化到 localStorage，键与邮件列表分开） */
interface AttachmentCols {
  size: number
  status: number
  actions: number
  message: number
  sender: number
  folder: number
  time: number
}

const COLS_KEY = "maildesk.attachmentCols"
const NAME_MIN = 180
/** 行左右内边距 px-4（32）：算可分配宽度时先扣掉 */
const ROW_CHROME = 32
const DEFAULT_COLS: AttachmentCols = {
  size: 80,
  status: 130,
  actions: 86,
  message: 200,
  sender: 130,
  folder: 110,
  time: 130
}
const COL_MIN: AttachmentCols = {
  size: 56,
  status: 64,
  actions: 86,
  message: 120,
  sender: 90,
  folder: 80,
  time: 110
}
/** 可调列从左到右的顺序：拖动某列左边缘时，宽度在它与左邻列之间转移 */
const COL_ORDER: (keyof AttachmentCols)[] = ["size", "status", "actions", "message", "sender", "folder", "time"]

const sumCols = (cols: AttachmentCols) => COL_ORDER.reduce((total, key) => total + cols[key], 0)

function clampCol(key: keyof AttachmentCols, value: unknown): number {
  const number = typeof value === "number" && Number.isFinite(value) ? value : DEFAULT_COLS[key]
  return Math.max(COL_MIN[key], Math.round(number))
}

/** 补齐缺失的列（例如 HMR 后旧 state 里还没有新增的列），避免宽度变成 auto、表头与行错位 */
function normalizeCols(input: Partial<AttachmentCols> | null | undefined): AttachmentCols {
  return {
    size: clampCol("size", input?.size),
    status: clampCol("status", input?.status),
    actions: clampCol("actions", input?.actions),
    message: clampCol("message", input?.message),
    sender: clampCol("sender", input?.sender),
    folder: clampCol("folder", input?.folder),
    time: clampCol("time", input?.time)
  }
}

function readCols(): AttachmentCols {
  try {
    const raw = window.localStorage.getItem(COLS_KEY)
    if (!raw) return DEFAULT_COLS
    return normalizeCols(JSON.parse(raw) as Partial<AttachmentCols>)
  } catch {
    return DEFAULT_COLS
  }
}

const STATUS_ITEMS: { value: "all" | "downloaded" | "downloading" | "missing"; label: string }[] = [
  { value: "all", label: "全部" },
  { value: "downloaded", label: "已下载" },
  { value: "downloading", label: "下载中" },
  { value: "missing", label: "未下载" }
]

/** 系统文件夹用中文角色名，与侧栏一致；自建文件夹保留服务器名。 */
const ROLE_LABEL: Record<string, string> = {
  inbox: "收件箱",
  sent: "已发送",
  drafts: "草稿",
  junk: "垃圾邮件",
  trash: "已删除",
  archive: "归档"
}

function formatStamp(ms: number | null): string {
  if (!ms) return "—"
  const date = new Date(ms)
  const pad = (value: number) => String(value).padStart(2, "0")
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function friendlyError(error: string | undefined): string {
  if (!error) return "下载失败，请稍后重试"
  if (error.startsWith("network:")) return "网络未连接，请稍后重试"
  if (error.startsWith("not-found:")) return "邮件或附件已不存在"
  return error.replace(/^[a-z-]+:\s*/i, "")
}

type RowStatus =
  | "downloaded"
  | "prefetching"
  | "downloading"
  | "error"
  | "missing"
  | "retrying"
  | "skipped"
  | "lost"

function statusOf(
  item: AttachmentListItem,
  live: Record<string, AttachmentStateEvent["status"]>
): RowStatus {
  const display = attachmentDisplayStatus({
    transferStatus: live[item.id],
    cached: item.cachedAt !== null || Boolean(item.localPath)
  })
  if (display === "prefetching" || display === "downloading" || display === "error") return display
  if (display === "cached" || display === "saving" || display === "saved") return "downloaded"
  // 本地账户 / 归档邮件的附件只剩本地一份：缓存丢了就无法再从服务器补下
  if (!item.removable) return "lost"
  if (item.prefetchState === "retrying") return "retrying"
  if (item.prefetchState === "skipped") return "skipped"
  return "missing"
}

export function AttachmentsPage({
  active,
  accounts,
  folders,
  query,
  onQueryChange,
  onOpenMessage
}: {
  /** 页签当前是否可见：隐藏时暂停记录滚动位置，重新可见时还原 */
  active: boolean
  accounts: Account[]
  /** 文件夹筛选选项：按邮箱账户分组，MailDesk 本地账户单独一组，避免「收件箱 / 已发送」重名 */
  folders: {
    serverGroups: { accountId: string; label: string; folders: { id: string; label: string }[] }[]
    local: { id: string; label: string }[]
  }
  /** 关键词由 App 持有（标题栏搜索框），附件页只负责展示结果 */
  query: string
  onQueryChange: (value: string) => void
  onOpenMessage: (id: string) => void
}) {
  const {
    status,
    folderId,
    sort,
    direction,
    setSort,
    setDirection,
    setFilter,
    clearFilters,
    items,
    total,
    loading,
    loadingMore,
    failed,
    notice,
    setNotice,
    progress,
    live,
    refresh,
    markItemRemoved,
    loadMore
  } = useAttachments({ query, onQueryChange })

  const scrollRef = useRef<HTMLDivElement>(null)
  // 多选：与邮件列表同一套交互（普通点击单选、Ctrl/⌘+点击增减、Shift+点击区间、Ctrl+A 全选已加载）
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [anchorId, setAnchorId] = useState<string | null>(null)
  // 批量任务：主进程通过 attachments:batch 推送运行计数；完成/取消后清空选择
  const [batch, setBatch] = useState<AttachmentBatchState | null>(null)
  const [batchStarting, setBatchStarting] = useState(false)
  const [removeConfirm, setRemoveConfirm] = useState<AttachmentBatchItem[] | null>(null)
  // 页签隐藏（display:none）后浏览器的 scrollTop 会变成 0，用 ref 自己记住；
  // programmatic 用来区分「还原滚动」触发的 scroll 与用户滚动，别把还原过程写回 0。
  const savedScroll = useRef(0)
  const programmaticScroll = useRef<number | null>(null)
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 12
  })
  const virtualRows = virtualizer.getVirtualItems()

  // 切回附件页签时还原滚动位置（内容已挂载，分页数据也还在，只需等一帧让虚拟列表重新量高）
  useLayoutEffect(() => {
    if (!active) return
    const element = scrollRef.current
    const target = savedScroll.current
    if (!element || target <= 0) return
    let frame = 0
    let cancelled = false
    const startedAt = performance.now()
    const apply = () => {
      if (cancelled || !element.isConnected) return
      element.scrollTop = target
      programmaticScroll.current = element.scrollTop
      if (Math.abs(element.scrollTop - target) > 1 && performance.now() - startedAt < 600) {
        frame = requestAnimationFrame(apply)
      }
    }
    frame = requestAnimationFrame(apply)
    return () => {
      cancelled = true
      cancelAnimationFrame(frame)
    }
  }, [active])

  // 滚动接近底部就自动翻下一页；请求本身在 hook 里去重
  useEffect(() => {
    const last = virtualRows[virtualRows.length - 1]
    if (!last) return
    if (last.index >= items.length - 10) loadMore()
  }, [virtualRows, items.length, loadMore])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(null), 3200)
    return () => window.clearTimeout(timer)
  }, [notice, setNotice])

  // 列宽：把手压在分界线上，宽度在分界线两侧两列之间转移；文件名列由剩余空间反推
  const [colsState, setCols] = useState<AttachmentCols>(readCols)
  const cols = normalizeCols(colsState)
  const colsRef = useRef(cols)
  colsRef.current = cols
  const headerRef = useRef<HTMLDivElement>(null)
  const [resizingCol, setResizingCol] = useState<keyof AttachmentCols | null>(null)

  /**
   * 拖动 key 列左侧的分界线：宽度在它与左邻列之间转移——key 变宽多少，左邻就窄多少。
   * 其余列（含文件名）完全不动，分界线严格跟着鼠标；左邻是文件名列时，
   * 文件名由剩余空间反推，所以只需要改 key 自己。
   */
  const startColResize = (key: keyof AttachmentCols, event: ReactPointerEvent<HTMLElement>) => {
    event.preventDefault()
    event.stopPropagation()
    const index = COL_ORDER.indexOf(key)
    const leftKey = index > 0 ? COL_ORDER[index - 1] : null
    const available = (headerRef.current?.clientWidth ?? 0) - ROW_CHROME
    const start = { ...colsRef.current }
    const leftWidth = leftKey ? start[leftKey] : Math.max(NAME_MIN, available - sumCols(start))
    const minLeft = leftKey ? COL_MIN[leftKey] : NAME_MIN
    const drag = {
      startX: event.clientX,
      start,
      leftKey,
      leftWidth,
      // 鼠标左移为正：右列最多涨到左邻只剩最小值，最多缩到自己最小值
      growMax: Math.max(0, leftWidth - minLeft),
      shrinkMax: Math.max(0, start[key] - COL_MIN[key])
    }
    setResizingCol(key)
    const onMove = (move: PointerEvent) => {
      const delta = Math.max(-drag.shrinkMax, Math.min(drag.growMax, drag.startX - move.clientX))
      const updated = { ...drag.start, [key]: drag.start[key] + delta }
      if (drag.leftKey) updated[drag.leftKey] = drag.leftWidth - delta
      // 拖拽期间以 ref 为准，pointerup 紧跟 move 时不会把旧值写回本地
      colsRef.current = updated
      setCols(updated)
    }
    const onEnd = () => {
      setResizingCol(null)
      window.localStorage.setItem(COLS_KEY, JSON.stringify(colsRef.current))
      window.removeEventListener("pointermove", onMove)
      window.removeEventListener("pointerup", onEnd)
      window.removeEventListener("pointercancel", onEnd)
    }
    window.addEventListener("pointermove", onMove)
    window.addEventListener("pointerup", onEnd)
    window.addEventListener("pointercancel", onEnd)
  }

  // 窗口变窄时从右往左收固定列，保证文件名列还留得下 NAME_MIN（与列表同一策略）
  useEffect(() => {
    const element = headerRef.current
    if (!element) return
    const clampToWidth = () => {
      const available = element.clientWidth - ROW_CHROME
      if (available <= 0) return
      setCols((current) => {
        const base = normalizeCols(current)
        let overflow = sumCols(base) - (available - NAME_MIN)
        if (overflow <= 0) return base
        const next = { ...base }
        for (let i = COL_ORDER.length - 1; i >= 0 && overflow > 0; i -= 1) {
          const item = COL_ORDER[i]
          const cut = Math.min(next[item] - COL_MIN[item], overflow)
          next[item] -= cut
          overflow -= cut
        }
        return overflow <= 0 ? next : base
      })
    }
    clampToWidth()
    const observer = new ResizeObserver(clampToWidth)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const resetCol = (key: keyof AttachmentCols) => {
    setCols((current) => {
      const next = { ...normalizeCols(current), [key]: DEFAULT_COLS[key] }
      window.localStorage.setItem(COLS_KEY, JSON.stringify(next))
      return next
    })
  }

  const toggleSort = useCallback(
    (next: AttachmentSort) => {
      if (next === sort) {
        setDirection(direction === "asc" ? "desc" : "asc")
        return
      }
      setSort(next)
      setDirection(next === "name" ? "asc" : "desc")
    },
    [sort, direction, setSort, setDirection]
  )

  const download = useCallback(
    async (item: AttachmentListItem) => {
      const result = await mail.attachments.download(item.messageId, item.id)
      if (!result.ok) setNotice(friendlyError(result.error))
    },
    [setNotice]
  )

  const cancelDownload = useCallback(async (item: AttachmentListItem) => {
    await mail.attachments.cancelDownload(item.id)
  }, [])

  const open = useCallback(
    async (item: AttachmentListItem) => {
      const result = await mail.attachments.open(item.messageId, item.id)
      if (!result.ok) setNotice(friendlyError(result.error))
    },
    [setNotice]
  )

  const locate = useCallback(
    async (item: AttachmentListItem, action: "reveal" | "copy") => {
      const result = await mail.attachments.locate(item.messageId, item.id, action)
      if (!result.ok) {
        setNotice("文件不在本地，请先下载")
        return
      }
      if (action === "copy") setNotice("已复制文件路径")
    },
    [setNotice]
  )

  const removeLocal = useCallback(
    async (item: AttachmentListItem) => {
      const result = await mail.attachments.remove(item.messageId, item.id)
      if (!result.ok) {
        setNotice(friendlyError(result.error))
        return
      }
      markItemRemoved(item.id)
      setNotice("已删除本地副本，可随时重新下载")
      // 「已下载 / 未下载」筛选下这行要进出列表，重查一次（全部视图只改状态即可）
      if (status !== "all") refresh()
    },
    [markItemRemoved, refresh, setNotice, status]
  )

  // 多选状态与当前已加载列表保持同步：刷新后剔除已不在列表里的 id；切筛选/排序/搜索时清空选择
  const order = useMemo(() => items.map((item) => item.id), [items])
  useEffect(() => {
    const loaded = new Set(order)
    setSelectedIds((current) => pruneSelection(current, loaded))
    setAnchorId((current) => (current && loaded.has(current) ? current : null))
  }, [order])
  useEffect(() => {
    setSelectedIds([])
    setAnchorId(null)
  }, [status, folderId, sort, direction, query])

  // Ctrl+A 选中全部已加载行 / Esc 清空选择（只在附件页签激活且无模态层 / 菜单时生效）。
  // 用捕获阶段抢在 App 的全局 useHotkeys 之前消费，避免 Ctrl+A 落到浏览器全选文本。
  useEffect(() => {
    if (!active) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return
      const combo = normalizeHotkey(event)
      if (combo !== "ctrl+a" && combo !== "escape") return
      if (isTypingTarget(event.target)) return
      if (
        document.querySelector(
          '[data-slot="dialog-content"], [data-slot="alert-dialog-content"], [data-slot="sheet-content"], [data-slot="attachment-preview"], [data-slot="dropdown-menu-content"], [data-slot="context-menu-content"], [data-slot="select-content"]'
        )
      ) {
        return
      }
      if (combo === "ctrl+a") {
        event.preventDefault()
        event.stopPropagation()
        const result = selectAll(order)
        setSelectedIds(result.ids)
        setAnchorId(result.anchor)
        return
      }
      if (selectedIds.length > 0) {
        event.preventDefault()
        event.stopPropagation()
        // 批量任务运行中不丢选择（进度条与取消按钮挂在选择条上）
        if (batch === null) {
          setSelectedIds([])
          setAnchorId(null)
        }
      }
    }
    window.addEventListener("keydown", onKeyDown, true)
    return () => window.removeEventListener("keydown", onKeyDown, true)
  }, [active, order, selectedIds, batch])

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds])
  const selectedRows = useMemo(
    () =>
      items
        .filter((item) => selectedSet.has(item.id))
        .map((item) => ({ item, status: statusOf(item, live) })),
    [items, selectedSet, live]
  )
  // 三个动作只把当前具备资格的项交给主进程（主进程仍会再校验一次，防止状态在点击瞬间变化）
  const downloadTargets = useMemo(
    () =>
      selectedRows
        .filter(
          ({ status }) =>
            status !== "downloaded" &&
            status !== "downloading" &&
            status !== "prefetching" &&
            status !== "lost"
        )
        .map(({ item }) => item),
    [selectedRows]
  )
  const saveTargets = useMemo(
    () => selectedRows.filter(({ status }) => status !== "lost").map(({ item }) => item),
    [selectedRows]
  )
  const removeTargets = useMemo(
    () =>
      selectedRows
        .filter(({ item, status }) => status === "downloaded" && item.removable)
        .map(({ item }) => item),
    [selectedRows]
  )

  const handleRowSelect = useCallback(
    (id: string, additive: boolean, range: boolean) => {
      if (range) {
        const result = selectRange(order, anchorId, id)
        setSelectedIds(result.ids)
        setAnchorId(result.anchor)
        return
      }
      if (additive) {
        const result = toggleSelection(selectedIds, id)
        setSelectedIds(result.ids)
        setAnchorId(result.anchor)
        return
      }
      const result = selectOnly(id)
      setSelectedIds(result.ids)
      setAnchorId(result.anchor)
    },
    [order, anchorId, selectedIds]
  )

  const clearSelection = useCallback(() => {
    setSelectedIds([])
    setAnchorId(null)
  }, [])

  const toBatchItems = useCallback(
    (rows: AttachmentListItem[]): AttachmentBatchItem[] =>
      rows.map((row) => ({ messageId: row.messageId, attachmentId: row.id })),
    []
  )

  const startBatch = useCallback(
    async (kind: "download" | "save" | "remove", payload: AttachmentBatchItem[]) => {
      if (payload.length === 0) return
      setBatchStarting(true)
      try {
        const result =
          kind === "download"
            ? await mail.attachments.batchDownload(payload)
            : kind === "save"
              ? await mail.attachments.batchSave(payload)
              : await mail.attachments.batchRemove(payload)
        if (result?.error) setNotice(friendlyError(result.error))
      } catch (error) {
        setNotice(friendlyError(error instanceof Error ? error.message : String(error)))
      } finally {
        setBatchStarting(false)
      }
    },
    [setNotice]
  )

  // 主进程逐项推送计数；完成 / 取消后收起选择条，底栏汇总结果
  const statusRef = useRef(status)
  statusRef.current = status
  useEffect(() => {
    const off = mail.attachments.onBatch((state) => {
      if (state.status === "running") {
        setBatch(state)
        return
      }
      setBatch(null)
      setSelectedIds([])
      setAnchorId(null)
      const parts: string[] = []
      if (state.status === "canceled") parts.push("已取消")
      parts.push(`完成 ${state.done}`)
      if (state.skipped > 0) parts.push(`跳过 ${state.skipped}`)
      if (state.failed > 0) parts.push(`失败 ${state.failed}`)
      setNotice(parts.join(" · "))
      if (state.kind === "remove" && statusRef.current !== "all") refresh()
    })
    return off
  }, [refresh, setNotice])

  const batchRunning = batchStarting || batch !== null
  const runDownloadSelected = useCallback(() => {
    if (batchRunning || downloadTargets.length === 0) return
    void startBatch("download", toBatchItems(downloadTargets))
  }, [batchRunning, downloadTargets, startBatch, toBatchItems])
  const runSaveSelected = useCallback(() => {
    if (batchRunning || saveTargets.length === 0) return
    void startBatch("save", toBatchItems(saveTargets))
  }, [batchRunning, saveTargets, startBatch, toBatchItems])
  const askRemoveSelected = useCallback(() => {
    if (batchRunning || removeTargets.length === 0) return
    setRemoveConfirm(toBatchItems(removeTargets))
  }, [batchRunning, removeTargets, toBatchItems])

  const empty = items.length === 0
  const filtered = status !== "all" || folderId !== "" || query.trim() !== ""
  const folderItems = [
    { value: "all", label: "全部文件夹" },
    ...folders.serverGroups.flatMap((group) =>
      group.folders.map((folder) => ({ value: folder.id, label: folder.label }))
    ),
    ...folders.local.map((folder) => ({ value: folder.id, label: folder.label }))
  ]

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-card">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-table-line px-4">
        {batch ? (
          <div className="flex min-w-0 items-center gap-2">
            <span className="relative flex h-8 items-center gap-2 overflow-hidden rounded-mac-control bg-foreground/[0.05] px-3 text-mac-callout text-mac-label">
              <Spinner className="size-3.5" />
              <span className="tabular-nums">
                {batch.done + batch.failed + batch.skipped} / {batch.total}
              </span>
              <span className="pointer-events-none absolute inset-x-2 bottom-0 h-0.5 overflow-hidden rounded-full bg-foreground/10">
                <span
                  className="block h-full rounded-full bg-primary transition-[width] duration-300"
                  style={{
                    width: `${
                      batch.total
                        ? Math.round(
                            ((batch.done + batch.failed + batch.skipped) / batch.total) * 100
                          )
                        : 0
                    }%`
                  }}
                />
              </span>
            </span>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="h-6 rounded-md px-2.5"
              onClick={() =>
                void mail.attachments
                  .cancelBatch(batch.id)
                  .catch((error) => reportError("取消批量任务失败", error))
              }
            >
              取消
            </Button>
          </div>
        ) : selectedRows.length > 0 ? (
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="flex items-center gap-1.5 pr-1 text-mac-callout text-mac-label">
              <span
                className="flex size-5 items-center justify-center rounded-[6px] bg-primary/10 text-primary"
                aria-hidden
              >
                <Check className="size-3" />
              </span>
              <span className="tabular-nums">已选 {selectedRows.length} 项</span>
            </span>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="h-6 rounded-md px-2.5"
              disabled={batchRunning || downloadTargets.length === 0}
              onClick={runDownloadSelected}
            >
              下载
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="h-6 rounded-md px-2.5"
              disabled={batchRunning || saveTargets.length === 0}
              onClick={runSaveSelected}
            >
              保存到…
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className={cn(
                "h-6 rounded-md px-2.5",
                !batchRunning && removeTargets.length > 0 && "text-destructive"
              )}
              disabled={batchRunning || removeTargets.length === 0}
              onClick={askRemoveSelected}
            >
              删除本地副本
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="取消选择"
              className="size-6 rounded-md"
              onClick={clearSelection}
            >
              <X className="size-3.5" />
            </Button>
          </div>
        ) : (
          <>
        <Select
          value={folderId || "all"}
          items={folderItems}
          onValueChange={(value) => setFilter({ folderId: value && value !== "all" ? value : "" })}
        >
          <SelectTrigger size="sm" className="h-8 w-[160px] text-mac-callout" aria-label="按文件夹筛选">
            <SelectValue />
          </SelectTrigger>
          <SelectContent style={{ maxHeight: "min(360px, calc(100vh - 120px))" }}>
            <SelectItem value="all">全部文件夹</SelectItem>
            {folders.serverGroups.length > 0 ? (
              <>
                <SelectSeparator />
                {folders.serverGroups.map((group, index) => (
                  <SelectGroup key={group.accountId}>
                    {index > 0 ? <SelectSeparator /> : null}
                    <SelectLabel>{group.label}</SelectLabel>
                    {group.folders.map((folder) => (
                      <SelectItem key={folder.id} value={folder.id}>
                        {folder.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                ))}
              </>
            ) : null}
            {folders.local.length > 0 ? (
              <>
                <SelectSeparator />
                <SelectGroup>
                  <SelectLabel>MailDesk</SelectLabel>
                  {folders.local.map((folder) => (
                    <SelectItem key={folder.id} value={folder.id}>
                      {folder.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </>
            ) : null}
          </SelectContent>
        </Select>
        <Tabs
          value={status}
          onValueChange={(value) => value && setFilter({ status: value as typeof status })}
          className="contents"
        >
          <TabsList aria-label="附件状态">
            {STATUS_ITEMS.map((item) => (
              <TabsTrigger key={item.value} value={item.value}>
                {item.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
          </>
        )}
      </div>

      <div
        ref={headerRef}
        className="flex h-7 shrink-0 items-stretch border-b border-mac-grid bg-card px-4 text-mac-subheadline text-mac-label-secondary"
      >
        <button
          type="button"
          onClick={() => toggleSort("name")}
          className={cn(
            "col-sep flex min-w-0 flex-1 items-center gap-1 pr-2 text-left transition-colors hover:text-mac-label",
            sort === "name" && "font-medium text-mac-label"
          )}
        >
          文件名
          {sort === "name" ? (
            direction === "asc" ? <CaretUp className="size-3" /> : <CaretDown className="size-3" />
          ) : null}
        </button>
        <div
          className="col-sep relative flex shrink-0 items-center justify-end pr-2"
          style={{ width: cols.size }}
        >
          <ColHandle
            label="大小"
            active={resizingCol === "size"}
            onStart={(event) => startColResize("size", event)}
            onReset={() => resetCol("size")}
          />
          <button
            type="button"
            onClick={() => toggleSort("size")}
            className={cn(
              "flex items-center gap-1 text-right transition-colors hover:text-mac-label",
              sort === "size" && "font-medium text-mac-label"
            )}
          >
            大小
            {sort === "size" ? (
              direction === "asc" ? <CaretUp className="size-3" /> : <CaretDown className="size-3" />
            ) : null}
          </button>
        </div>
        <div className="col-sep relative flex shrink-0 items-center justify-center" style={{ width: cols.status }}>
          <ColHandle
            label="状态"
            active={resizingCol === "status"}
            onStart={(event) => startColResize("status", event)}
            onReset={() => resetCol("status")}
          />
          状态
        </div>
        <div className="col-sep relative flex shrink-0 items-center justify-center" style={{ width: cols.actions }}>
          <ColHandle
            label="操作"
            active={resizingCol === "actions"}
            onStart={(event) => startColResize("actions", event)}
            onReset={() => resetCol("actions")}
          />
          操作
        </div>
        <div
          className="col-sep relative flex min-w-0 shrink-0 items-center pl-2"
          style={{ width: cols.message }}
        >
          <ColHandle
            label="所属邮件"
            active={resizingCol === "message"}
            onStart={(event) => startColResize("message", event)}
            onReset={() => resetCol("message")}
          />
          <span className="truncate">所属邮件</span>
        </div>
        <div
          className="col-sep relative flex min-w-0 shrink-0 items-center pl-2"
          style={{ width: cols.sender }}
        >
          <ColHandle
            label="发件人"
            active={resizingCol === "sender"}
            onStart={(event) => startColResize("sender", event)}
            onReset={() => resetCol("sender")}
          />
          <span className="truncate">发件人</span>
        </div>
        <div className="col-sep relative flex min-w-0 shrink-0 items-center pl-2" style={{ width: cols.folder }}>
          <ColHandle
            label="文件夹"
            active={resizingCol === "folder"}
            onStart={(event) => startColResize("folder", event)}
            onReset={() => resetCol("folder")}
          />
          <span className="truncate">文件夹</span>
        </div>
        <div
          className="relative flex shrink-0 items-center justify-end pl-2"
          style={{ width: cols.time }}
        >
          <ColHandle
            label="时间"
            active={resizingCol === "time"}
            onStart={(event) => startColResize("time", event)}
            onReset={() => resetCol("time")}
          />
          <button
            type="button"
            onClick={() => toggleSort("time")}
            className={cn(
              "flex items-center gap-1 text-right transition-colors hover:text-mac-label",
              sort === "time" && "font-medium text-mac-label"
            )}
          >
            时间
            {sort === "time" ? (
              direction === "asc" ? <CaretUp className="size-3" /> : <CaretDown className="size-3" />
            ) : null}
          </button>
        </div>
      </div>

      <ScrollArea
        className="min-h-0 flex-1"
        viewportRef={scrollRef}
        viewportClassName="relative"
        viewportProps={{
          onScroll: (event) => {
            // ScrollArea 内容高度变化时补发的合成 scroll 只用于重算滚动条，不参与滚动位置记忆 / 翻页
            if (!event.nativeEvent.isTrusted) return
            const element = event.currentTarget
            const programmatic = programmaticScroll.current
            programmaticScroll.current = null
            if (active && (programmatic === null || Math.abs(element.scrollTop - programmatic) > 1)) {
              savedScroll.current = element.scrollTop
            }
            if (element.scrollHeight - element.scrollTop - element.clientHeight < 480) loadMore()
          }
        }}
      >
        {loading && empty ? (
          <div className="space-y-px pt-1">
            {Array.from({ length: 6 }).map((_, index) => (
              <div key={index} className={cn(ROW_LAYOUT, "h-8")}>
                <div className="flex min-w-0 flex-1">
                  <div className="h-3 w-40 rounded bg-foreground/[0.06]" />
                </div>
                <div className="flex shrink-0 justify-end" style={{ width: cols.size }}>
                  <div className="h-3 w-10 rounded bg-foreground/[0.05]" />
                </div>
                <div className="flex shrink-0 justify-center" style={{ width: cols.status }}>
                  <div className="h-3 w-14 rounded bg-foreground/[0.05]" />
                </div>
                <div className="flex shrink-0 items-center justify-center gap-0.5" style={{ width: cols.actions }}>
                  <div className="size-6 rounded bg-foreground/[0.04]" />
                  <div className="size-6 rounded bg-foreground/[0.04]" />
                  <div className="size-6 rounded bg-foreground/[0.04]" />
                </div>
                <div className="flex min-w-0 shrink-0" style={{ width: cols.message }}>
                  <div className="h-3 w-32 rounded bg-foreground/[0.05]" />
                </div>
                <div className="flex min-w-0 shrink-0" style={{ width: cols.sender }}>
                  <div className="h-3 w-20 rounded bg-foreground/[0.05]" />
                </div>
                <div className="flex min-w-0 shrink-0" style={{ width: cols.folder }}>
                  <div className="h-3 w-12 rounded bg-foreground/[0.05]" />
                </div>
                <div className="flex shrink-0 justify-end" style={{ width: cols.time }}>
                  <div className="h-3 w-16 rounded bg-foreground/[0.05]" />
                </div>
              </div>
            ))}
          </div>
        ) : failed && empty ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-mac-body text-muted-foreground">
            <span>加载失败</span>
            <button
              type="button"
              onClick={refresh}
              className="h-8 rounded-md bg-foreground/[0.05] px-3 text-mac-callout text-foreground transition-colors hover:bg-foreground/[0.08]"
            >
              重试
            </button>
          </div>
        ) : empty ? (
          <Empty className="h-full gap-3 p-0 text-muted-foreground">
            <EmptyMedia className="mb-0">
              <Paperclip className="size-8 opacity-40" />
            </EmptyMedia>
            <EmptyHeader>
              <EmptyTitle className="text-mac-body font-normal text-muted-foreground">
                {accounts.length === 0
                  ? "还没有配置账户"
                  : filtered
                    ? "没有匹配的附件"
                    : "这个邮箱还没有附件"}
              </EmptyTitle>
            </EmptyHeader>
            {filtered && accounts.length > 0 ? (
              <EmptyContent>
                <button
                  type="button"
                  onClick={clearFilters}
                  className="h-7 rounded-mac-control bg-mac-control px-3 text-mac-caption text-mac-label transition-colors hover:bg-mac-control-pressed"
                >
                  清除筛选
                </button>
              </EmptyContent>
            ) : null}
          </Empty>
        ) : (
          <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
            {virtualRows.map((virtualRow) => {
              const item = items[virtualRow.index]
              if (!item) return null
              return (
                <AttachmentRow
                  key={item.id}
                  item={item}
                  cols={cols}
                  status={statusOf(item, live)}
                  progress={progress[item.id]}
                  selected={selectedSet.has(item.id)}
                  selectionCount={selectedRows.length}
                  batchRunning={batchRunning}
                  canBatchDownload={downloadTargets.length > 0}
                  canBatchSave={saveTargets.length > 0}
                  canBatchRemove={removeTargets.length > 0}
                  first={virtualRow.index === 0}
                  last={virtualRow.index === items.length - 1}
                  onSelect={(additive, range) => handleRowSelect(item.id, additive, range)}
                  onBatchDownload={runDownloadSelected}
                  onBatchSave={runSaveSelected}
                  onBatchRemove={askRemoveSelected}
                  onClearSelection={clearSelection}
                  onDownload={download}
                  onCancel={cancelDownload}
                  onOpen={open}
                  onLocate={locate}
                  onRemove={removeLocal}
                  onOpenMessage={onOpenMessage}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    right: 0,
                    height: ROW_HEIGHT,
                    transform: `translateY(${virtualRow.start}px)`
                  }}
                />
              )
            })}
          </div>
        )}
      </ScrollArea>

      <div className="flex h-7 shrink-0 items-center justify-between border-t border-table-line px-4 text-mac-caption text-mac-label-secondary">
        <span className="tabular-nums">
          已显示 {items.length} / {total}
          {loadingMore ? " · 正在加载…" : ""}
        </span>
        {notice ? <span className="text-mac-caption text-mac-label-secondary">{notice}</span> : null}
      </div>

      <AlertDialog
        open={removeConfirm !== null}
        onOpenChange={(open) => {
          if (!open) setRemoveConfirm(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除 {removeConfirm?.length ?? 0} 个附件的本地副本？</AlertDialogTitle>
            <AlertDialogDescription className="leading-relaxed">
              已另存到其他位置的文件不受影响
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button variant="secondary" onClick={() => setRemoveConfirm(null)}>
              取消
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                const items = removeConfirm ?? []
                setRemoveConfirm(null)
                void startBatch("remove", items)
              }}
            >
              删除本地副本
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

function AttachmentRow({
  item,
  cols,
  status,
  progress,
  selected = false,
  selectionCount = 0,
  batchRunning = false,
  canBatchDownload = false,
  canBatchSave = false,
  canBatchRemove = false,
  first = false,
  last = false,
  onSelect,
  onBatchDownload,
  onBatchSave,
  onBatchRemove,
  onClearSelection,
  onDownload,
  onCancel,
  onOpen,
  onLocate,
  onRemove,
  onOpenMessage,
  style
}: {
  item: AttachmentListItem
  /** 表头当前列宽（行与表头共用同一套取值） */
  cols: AttachmentCols
  status: RowStatus
  progress?: AttachmentProgressView
  selected?: boolean
  /** 当前多选集合里的行数（选中行右键出批量菜单） */
  selectionCount?: number
  batchRunning?: boolean
  canBatchDownload?: boolean
  canBatchSave?: boolean
  canBatchRemove?: boolean
  /** 第一行 / 最后一行：高亮条与表头、底栏的间距补成和行间距一致（行间是 2+2=4px） */
  first?: boolean
  last?: boolean
  /** additive = Ctrl/⌘ 点击，range = Shift 点击 */
  onSelect: (additive: boolean, range: boolean) => void
  onBatchDownload: () => void
  onBatchSave: () => void
  onBatchRemove: () => void
  onClearSelection: () => void
  onDownload: (item: AttachmentListItem) => void
  onCancel: (item: AttachmentListItem) => void
  onOpen: (item: AttachmentListItem) => void
  onLocate: (item: AttachmentListItem, action: "reveal" | "copy") => void
  onRemove: (item: AttachmentListItem) => void
  onOpenMessage: (id: string) => void
  style: CSSProperties
}) {
  const Icon = attachmentIcons[attachmentKind(item.filename, item.mime)]
  // MailDesk 本地文件夹带前缀：与服务器文件夹同名（例如两个「已删除」）时能区分开
  const folderText = item.folderLocal
    ? `MailDesk · ${item.folderName}`
    : (ROLE_LABEL[item.folderRole ?? ""] ?? item.folderName)
  const percent =
    progress && progress.total && progress.total > 0
      ? Math.min(99, Math.round((progress.loaded / progress.total) * 100))
      : null
  const downloaded = status === "downloaded"
  const refreshing = status === "prefetching" || status === "downloading"
  const failed = status === "error"

  const row = (
    <div
      tabIndex={0}
      aria-label={`${item.filename ?? "附件"}，回车打开所属邮件`}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return
        if (event.key === "Enter") {
          event.preventDefault()
          onOpenMessage(item.messageId)
        } else if (event.key === " ") {
          event.preventDefault()
          onSelect(false, false)
        }
      }}
      onClick={(event) => onSelect(event.ctrlKey || event.metaKey, event.shiftKey)}
      className={cn(
        ROW_LAYOUT,
        "group relative isolate h-8 cursor-default text-mac-body outline-none focus-visible:mac-focus-ring",
        // hover / 选中的底色画在圆角伪元素上（对齐 Cupertino Table 的 5px 圆角高亮条），不影响文字
        "before:pointer-events-none before:absolute before:inset-x-1.5 before:-z-10 before:rounded-[5px] before:opacity-0 before:transition-opacity before:duration-100",
        first && last
          ? "before:top-1 before:bottom-1"
          : first
            ? "before:top-1 before:bottom-0.5"
            : last
              ? "before:top-0.5 before:bottom-1"
              : "before:inset-y-0.5",
        selected
          ? "before:bg-mac-selection before:opacity-100 [&_*]:text-white!"
          : "before:bg-mac-content-alternate hover:before:opacity-100"
      )}
      style={style}
      onDoubleClick={() => onOpenMessage(item.messageId)}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2 pr-2">
        <Icon className="size-4 shrink-0 text-mac-label-secondary" />
        <span className="truncate" title={item.filename ?? "附件"}>
          {item.filename ?? "附件"}
        </span>
      </div>
      <span
        className="shrink-0 pr-2 text-right tabular-nums text-mac-label-secondary"
        style={{ width: cols.size }}
      >
        {formatSize(item.size ?? 0)}
      </span>
      <div
        className="relative flex min-w-0 shrink-0 items-center justify-center"
        style={{ width: cols.status }}
        role={refreshing ? "progressbar" : undefined}
        aria-valuemin={refreshing ? 0 : undefined}
        aria-valuemax={refreshing ? 100 : undefined}
        aria-valuenow={refreshing && percent !== null ? percent : undefined}
        aria-label={refreshing ? (status === "prefetching" ? "自动下载中" : "手动下载中") : undefined}
      >
        {/* 状态列：进行中用「来源图标 + 百分比 + 底部 2px 进度线」（窄列也放得下）；
            手动下载 hover 时百分比换成取消按钮，自动预取不可取消（2026-12-15 方案 A） */}
        <div className="flex w-full items-center justify-center gap-1 whitespace-nowrap">
          {downloaded ? (
            <span className="text-mac-green">已下载</span>
          ) : refreshing ? (
            <>
              {status === "prefetching" ? (
                <CloudArrowDown className="size-3 shrink-0 text-mac-accent/70" />
              ) : (
                <DownloadSimple className="size-3 shrink-0 text-mac-accent" />
              )}
              {percent !== null ? (
                <span
                  className={cn(
                    "tabular-nums text-mac-label",
                    status === "downloading" && "group-hover:hidden"
                  )}
                >
                  {percent}%
                </span>
              ) : (
                <Spinner className="size-3.5 shrink-0 text-mac-accent" />
              )}
              {status === "downloading" ? (
                <button
                  type="button"
                  aria-label="取消下载"
                  onClick={(event) => {
                    event.stopPropagation()
                    onCancel(item)
                  }}
                  className="hidden size-4 shrink-0 items-center justify-center rounded text-mac-label-secondary transition-colors hover:bg-destructive/10 hover:text-destructive group-hover:flex"
                >
                  <X className="size-3" />
                </button>
              ) : null}
            </>
          ) : failed ? (
            <span className="text-mac-red">失败</span>
          ) : status === "lost" ? (
            <span className="text-mac-red">已丢失</span>
          ) : status === "retrying" ? (
            <span className="text-mac-label-secondary">等待重试</span>
          ) : status === "skipped" ? (
            <span className="text-mac-label-secondary">已跳过</span>
          ) : (
            <span className="text-mac-label-secondary">未下载</span>
          )}
        </div>
        {refreshing && percent !== null ? (
          <div
            className={cn(
              "pointer-events-none absolute inset-x-2 bottom-0 h-0.5 overflow-hidden rounded-full",
              selected ? "bg-white/25" : "bg-foreground/10"
            )}
          >
            <div
              className={cn(
                "h-full rounded-full transition-[width] duration-300",
                selected
                  ? "bg-white"
                  : status === "prefetching"
                    ? "bg-primary/60"
                    : "bg-primary"
              )}
              style={{ width: `${percent}%` }}
            />
          </div>
        ) : null}
      </div>
      {/* 操作列常驻：打开 / 定位 / 删除本地副本（复制路径留在右键菜单）；未下载时置灰，唯一副本的删除不可用（2026-12-07） */}
      <div className="flex shrink-0 items-center justify-center gap-0.5" style={{ width: cols.actions }}>
        <RowButton label="打开附件" disabled={!downloaded} onClick={() => onOpen(item)}>
          <ArrowSquareOut className="size-3.5" />
        </RowButton>
        <RowButton
          label="在文件夹中显示"
          disabled={!downloaded}
          onClick={() => onLocate(item, "reveal")}
        >
          <FolderOpen className="size-3.5" />
        </RowButton>
        <RowButton
          label={item.removable ? "删除本地副本" : "本地或归档邮件的附件是唯一副本"}
          disabled={!downloaded || !item.removable}
          onClick={() => onRemove(item)}
        >
          <Trash className="size-3.5" />
        </RowButton>
      </div>
      <span
        className="min-w-0 shrink-0 truncate pl-2"
        style={{ width: cols.message }}
        title={item.subject ?? ""}
      >
        {item.subject || "(无主题)"}
      </span>
      <span
        className="shrink-0 truncate pl-2 text-mac-label-secondary"
        style={{ width: cols.sender }}
        title={item.fromName || item.fromAddr || ""}
      >
        {item.fromName || item.fromAddr || "—"}
      </span>
      <span
        className="shrink-0 truncate pl-2 text-mac-label-secondary"
        style={{ width: cols.folder }}
        title={folderText}
      >
        {folderText}
      </span>
      <span
        className="shrink-0 pl-2 text-right tabular-nums text-mac-label-secondary"
        style={{ width: cols.time }}
        title={formatStamp(item.sentAt)}
      >
        {formatStamp(item.sentAt)}
      </span>
    </div>
  )

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{row}</ContextMenuTrigger>
      <ContextMenuContent className="w-48">
        {selected && selectionCount > 0 ? (
          <>
            <ContextMenuItem
              disabled={!canBatchDownload || batchRunning}
              onSelect={onBatchDownload}
            >
              下载
            </ContextMenuItem>
            <ContextMenuItem disabled={!canBatchSave || batchRunning} onSelect={onBatchSave}>
              保存到…
            </ContextMenuItem>
            <ContextMenuItem
              disabled={!canBatchRemove || batchRunning}
              onSelect={onBatchRemove}
            >
              删除本地副本
            </ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem onSelect={onClearSelection}>取消选择</ContextMenuItem>
          </>
        ) : (
          <>
            {refreshing ? (
              <>
                {status === "downloading" ? (
                  <ContextMenuItem onSelect={() => void mail.attachments.cancelDownload(item.id)}>
                    取消下载
                  </ContextMenuItem>
                ) : null}
                <ContextMenuItem onSelect={() => onOpenMessage(item.messageId)}>
                  打开所属邮件
                </ContextMenuItem>
              </>
            ) : downloaded ? (
              <>
                <ContextMenuItem onSelect={() => onOpen(item)}>打开</ContextMenuItem>
                <ContextMenuItem onSelect={() => onOpenMessage(item.messageId)}>
                  打开所属邮件
                </ContextMenuItem>
                <ContextMenuItem onSelect={() => onLocate(item, "reveal")}>
                  在文件夹中显示
                </ContextMenuItem>
                <ContextMenuItem onSelect={() => onLocate(item, "copy")}>复制文件路径</ContextMenuItem>
                {item.removable ? (
                  <>
                    <ContextMenuSeparator />
                    <ContextMenuItem onSelect={() => onRemove(item)}>删除本地副本</ContextMenuItem>
                  </>
                ) : null}
              </>
            ) : status === "lost" ? (
              <ContextMenuItem onSelect={() => onOpenMessage(item.messageId)}>
                打开所属邮件
              </ContextMenuItem>
            ) : (
              <>
                <ContextMenuItem onSelect={() => onDownload(item)}>
                  {failed ? "重新下载" : "下载"}
                </ContextMenuItem>
                <ContextMenuItem onSelect={() => onOpenMessage(item.messageId)}>
                  打开所属邮件
                </ContextMenuItem>
              </>
            )}
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  )
}

/** 列分隔线上的拖拽把手：双击恢复该列默认宽度（与邮件列表表头同一套交互） */
function ColHandle({
  label,
  active,
  onStart,
  onReset
}: {
  label: string
  active: boolean
  onStart: (event: ReactPointerEvent<HTMLElement>) => void
  onReset: () => void
}) {
  return (
    <Tip label={`拖动调整「${label}」列宽，双击恢复默认`}>
      <span
        role="separator"
        aria-orientation="vertical"
        onPointerDown={onStart}
        onDoubleClick={(event) => {
          event.stopPropagation()
          onReset()
        }}
        className="group/col absolute inset-y-0 -left-[2px] w-[6px] cursor-col-resize touch-none"
      >
        <span
          className={cn(
            "absolute inset-y-0 left-[1px] w-px bg-transparent transition-colors group-hover/col:bg-mac-accent/70",
            active && "bg-mac-accent"
          )}
        />
      </span>
    </Tip>
  )
}

function RowButton({
  label,
  onClick,
  disabled = false,
  children
}: {
  label: string
  onClick: () => void
  disabled?: boolean
  children: ReactNode
}) {
  return (
    <Tip label={label}>
      <button
        type="button"
        aria-label={label}
        disabled={disabled}
        onClick={(event) => {
          event.stopPropagation()
          onClick()
        }}
        className={cn(
          "flex size-6 items-center justify-center rounded-mac-control text-mac-label-secondary transition-colors hover:bg-mac-fill-secondary hover:text-mac-label",
          disabled && "pointer-events-none opacity-30"
        )}
      >
        {children}
      </button>
    </Tip>
  )
}
