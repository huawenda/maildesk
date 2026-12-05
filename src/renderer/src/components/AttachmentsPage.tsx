import { useCallback, useEffect, useLayoutEffect, useRef } from "react"
import type { CSSProperties, ReactNode } from "react"
import { useVirtualizer } from "@tanstack/react-virtual"
import {
  ArrowsClockwise,
  ArrowSquareOut,
  CaretDown,
  CaretUp,
  CheckCircle,
  DownloadSimple,
  FileArchive,
  FileImage,
  FileText,
  FileXls,
  FolderOpen,
  MagnifyingGlass,
  Paperclip,
  X
} from "@phosphor-icons/react"
import type { Account, AttachmentListItem, AttachmentStateEvent } from "@shared/types"
import { OverlayScrollbar } from "@/components/OverlayScrollbar"
import { Tip } from "@/components/ui/tooltip"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from "@/components/ui/context-menu"
import { useAttachments, type AttachmentProgressView, type AttachmentSort } from "@/hooks/use-attachments"
import { attachmentDisplayStatus } from "@/lib/attachment-status"
import { attachmentKind } from "@/lib/live"
import { formatSize } from "@/lib/format"
import { mail } from "@/lib/ipc"
import { cn } from "@/lib/utils"

const ROW_HEIGHT = 44

const attachmentIcons = {
  image: FileImage,
  pdf: FileText,
  doc: FileText,
  sheet: FileXls,
  zip: FileArchive,
  other: FileText
} as const

const GRID =
  "grid grid-cols-[minmax(200px,1.6fr)_80px_130px_minmax(160px,1.3fr)_110px_130px] items-center gap-3 px-4"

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

type RowStatus = "downloaded" | "prefetching" | "downloading" | "error" | "missing"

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
  return "missing"
}

export function AttachmentsPage({
  active,
  accounts,
  folders,
  onOpenMessage
}: {
  /** 页签当前是否可见：隐藏时暂停记录滚动位置，重新可见时还原 */
  active: boolean
  accounts: Account[]
  /** 文件夹筛选选项：服务端账户与 MailDesk 本地账户分开，避免「收件箱 / 已发送」重名 */
  folders: {
    server: { id: string; label: string }[]
    local: { id: string; label: string }[]
  }
  onOpenMessage: (id: string) => void
}) {
  const {
    query,
    setQuery,
    status,
    accountId,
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
    loadMore
  } = useAttachments()

  const scrollRef = useRef<HTMLDivElement>(null)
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

  const empty = items.length === 0
  const filtered = status !== "all" || accountId !== "" || folderId !== "" || query.trim() !== ""
  const folderItems = [
    { value: "all", label: "全部文件夹" },
    ...folders.server.map((folder) => ({ value: folder.id, label: folder.label })),
    ...folders.local.map((folder) => ({ value: folder.id, label: folder.label }))
  ]
  const accountItems = [
    { value: "all", label: "全部账户" },
    ...accounts.map((account) => ({ value: account.id, label: account.email }))
  ]

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-card">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-table-line px-4">
        <div className="relative">
          <MagnifyingGlass className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索文件名 / 主题 / 发件人"
            aria-label="搜索附件"
            className="h-8 w-[240px] pl-7 text-[12.5px]"
          />
        </div>
        <Select
          value={folderId || "all"}
          items={folderItems}
          onValueChange={(value) => setFilter({ folderId: value && value !== "all" ? value : "" })}
        >
          <SelectTrigger size="sm" className="h-8 w-[160px] text-[12.5px]" aria-label="按文件夹筛选">
            <SelectValue />
          </SelectTrigger>
          <SelectContent style={{ maxHeight: "min(360px, calc(100vh - 120px))" }}>
            <SelectItem value="all">全部文件夹</SelectItem>
            {folders.server.length > 0 ? (
              <>
                <SelectSeparator />
                <SelectGroup>
                  <SelectLabel>
                    {accounts.length === 1 ? accounts[0].email : "服务端账户"}
                  </SelectLabel>
                  {folders.server.map((folder) => (
                    <SelectItem key={folder.id} value={folder.id}>
                      {folder.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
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
        <ToggleGroup
          value={[status]}
          onValueChange={(value) => value[0] && setFilter({ status: value[0] as typeof status })}
          aria-label="附件状态"
          size="sm"
          className="gap-0.5 rounded-md bg-foreground/[0.05] p-0.5"
        >
          {STATUS_ITEMS.map((item) => (
            <ToggleGroupItem key={item.value} value={item.value}>
              {item.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        {accounts.length > 1 ? (
          <Select value={accountId || "all"} items={accountItems} onValueChange={(value) => setFilter({ accountId: value && value !== "all" ? value : "" })}>
            <SelectTrigger size="sm" className="h-8 w-[180px] text-[12.5px]" aria-label="按账户筛选">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">全部账户</SelectItem>
              {accounts.map((account) => (
                <SelectItem key={account.id} value={account.id}>
                  {account.email}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}
        <span className="ml-auto text-[12px] tabular-nums text-muted-foreground">共 {total} 个附件</span>
        <Tip label="刷新">
          <button
            type="button"
            onClick={refresh}
            aria-label="刷新"
            className="flex size-7 items-center justify-center rounded-mac-control text-mac-label-secondary transition-colors hover:bg-mac-fill-secondary hover:text-mac-label"
          >
            <ArrowsClockwise className={cn("size-3.5", loading && "animate-spin")} />
          </button>
        </Tip>
      </div>

      <div
        className={cn(
          "flex h-7 shrink-0 items-center border-b border-table-line bg-card text-mac-caption text-mac-label-secondary",
          GRID
        )}
      >
        <button
          type="button"
          onClick={() => toggleSort("name")}
          className={cn(
            "flex items-center gap-1 text-left transition-colors hover:text-mac-label",
            sort === "name" && "font-medium text-mac-label"
          )}
        >
          文件名
          {sort === "name" ? (
            direction === "asc" ? <CaretUp className="size-3" /> : <CaretDown className="size-3" />
          ) : null}
        </button>
        <button
          type="button"
          onClick={() => toggleSort("size")}
          className={cn(
            "flex items-center gap-1 text-left transition-colors hover:text-mac-label",
            sort === "size" && "font-medium text-mac-label"
          )}
        >
          大小
          {sort === "size" ? (
            direction === "asc" ? <CaretUp className="size-3" /> : <CaretDown className="size-3" />
          ) : null}
        </button>
        <span>状态</span>
        <span>所属邮件</span>
        <span>文件夹</span>
        <button
          type="button"
          onClick={() => toggleSort("time")}
          className={cn(
            "flex items-center justify-end gap-1 text-right transition-colors hover:text-mac-label",
            sort === "time" && "font-medium text-mac-label"
          )}
        >
          时间
          {sort === "time" ? (
            direction === "asc" ? <CaretUp className="size-3" /> : <CaretDown className="size-3" />
          ) : null}
        </button>
      </div>

      <div
        ref={scrollRef}
        className="scrollbar-overlay relative min-h-0 flex-1 overflow-y-auto"
        onScroll={(event) => {
          const element = event.currentTarget
          const programmatic = programmaticScroll.current
          programmaticScroll.current = null
          if (active && (programmatic === null || Math.abs(element.scrollTop - programmatic) > 1)) {
            savedScroll.current = element.scrollTop
          }
          if (element.scrollHeight - element.scrollTop - element.clientHeight < 480) loadMore()
        }}
      >
        {loading && empty ? (
          <div className="space-y-px pt-1">
            {Array.from({ length: 6 }).map((_, index) => (
              <div key={index} className={cn(GRID, "h-11")}>
                <div className="h-3 w-40 rounded bg-foreground/[0.06]" />
                <div className="h-3 w-10 rounded bg-foreground/[0.05]" />
                <div className="h-3 w-14 rounded bg-foreground/[0.05]" />
                <div className="h-3 w-32 rounded bg-foreground/[0.05]" />
                <div className="h-3 w-12 rounded bg-foreground/[0.05]" />
                <div className="h-3 w-16 rounded bg-foreground/[0.05]" />
              </div>
            ))}
          </div>
        ) : failed && empty ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-[13px] text-muted-foreground">
            <span>加载失败</span>
            <button
              type="button"
              onClick={refresh}
              className="h-8 rounded-md bg-foreground/[0.05] px-3 text-[12.5px] text-foreground transition-colors hover:bg-foreground/[0.08]"
            >
              重试
            </button>
          </div>
        ) : empty ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-muted-foreground">
            <Paperclip className="size-8 opacity-40" />
            <div className="text-[13px]">
              {accounts.length === 0
                ? "还没有配置账户"
                : filtered
                  ? "没有匹配的附件"
                  : "这个邮箱还没有附件"}
            </div>
            {filtered && accounts.length > 0 ? (
              <button
                type="button"
                onClick={clearFilters}
                className="h-7 rounded-mac-control bg-mac-control px-3 text-mac-caption text-mac-label transition-colors hover:bg-mac-control-pressed"
              >
                清除筛选
              </button>
            ) : null}
          </div>
        ) : (
          <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
            {virtualRows.map((virtualRow) => {
              const item = items[virtualRow.index]
              if (!item) return null
              return (
                <AttachmentRow
                  key={item.id}
                  item={item}
                  status={statusOf(item, live)}
                  progress={progress[item.id]}
                  last={virtualRow.index === items.length - 1}
                  onDownload={download}
                  onOpen={open}
                  onLocate={locate}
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
        <OverlayScrollbar target={scrollRef} />
      </div>

      <div className="flex h-7 shrink-0 items-center justify-between border-t border-table-line px-4 text-mac-caption text-mac-label-secondary">
        <span className="tabular-nums">
          已显示 {items.length} / {total}
          {loadingMore ? " · 正在加载…" : ""}
        </span>
        {notice ? <span className="text-mac-caption text-mac-label-secondary">{notice}</span> : null}
      </div>
    </div>
  )
}

function AttachmentRow({
  item,
  status,
  progress,
  last = false,
  onDownload,
  onOpen,
  onLocate,
  onOpenMessage,
  style
}: {
  item: AttachmentListItem
  status: RowStatus
  progress?: AttachmentProgressView
  /** 最后一行不再画底线，交给底部状态栏的 border-t（否则两条 1px 线贴在一起变双线） */
  last?: boolean
  onDownload: (item: AttachmentListItem) => void
  onOpen: (item: AttachmentListItem) => void
  onLocate: (item: AttachmentListItem, action: "reveal" | "copy") => void
  onOpenMessage: (id: string) => void
  style: CSSProperties
}) {
  const Icon = attachmentIcons[attachmentKind(item.filename, item.mime)]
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
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault()
          onOpenMessage(item.messageId)
        }
      }}
      className={cn(
        GRID,
        "group h-11 cursor-default border-b border-row-line text-mac-body outline-none hover:bg-row-hover focus-visible:mac-focus-ring",
        last && "border-b-0"
      )}
      style={style}
      onDoubleClick={() => onOpenMessage(item.messageId)}
    >
      <div className="flex min-w-0 items-center gap-2">
        <Icon className="size-4 shrink-0 text-mac-label-secondary" />
        <span className="truncate" title={item.filename ?? "附件"}>
          {item.filename ?? "附件"}
        </span>
      </div>
      <span className="tabular-nums text-mac-label-secondary">{formatSize(item.size ?? 0)}</span>
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex items-center gap-1.5">
          {downloaded ? (
            <span className="flex items-center gap-1 text-mac-green">
              <CheckCircle className="size-3.5" /> 已下载
            </span>
          ) : refreshing ? (
            <span className="text-mac-accent">{status === "prefetching" ? "自动下载中" : "下载中"}</span>
          ) : failed ? (
            <span className="text-mac-red">失败</span>
          ) : (
            <span className="text-mac-label-secondary">未下载</span>
          )}
          {refreshing && percent !== null ? (
            <span className="text-mac-caption tabular-nums text-mac-label-secondary">{percent}%</span>
          ) : null}
          <div className="ml-auto flex items-center gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
            {refreshing ? (
              status === "downloading" ? (
                <RowButton label="取消下载" onClick={() => void mail.attachments.cancelDownload(item.id)}>
                  <X className="size-3.5" />
                </RowButton>
              ) : null
            ) : downloaded ? (
              <>
                <RowButton label="打开" onClick={() => onOpen(item)}>
                  <ArrowSquareOut className="size-3.5" />
                </RowButton>
                <RowButton label="在文件夹中显示" onClick={() => onLocate(item, "reveal")}>
                  <FolderOpen className="size-3.5" />
                </RowButton>
              </>
            ) : (
              <RowButton label={failed ? "重新下载" : "下载"} onClick={() => onDownload(item)}>
                <DownloadSimple className="size-3.5" />
              </RowButton>
            )}
          </div>
        </div>
        {refreshing ? (
          <div className="h-0.5 w-full overflow-hidden rounded-full bg-mac-accent/15">
            <div
              className="h-full rounded-full bg-mac-accent transition-[width] duration-150"
              style={{ width: percent === null ? "20%" : `${percent}%` }}
            />
          </div>
        ) : null}
      </div>
      <div className="min-w-0">
        <div className="truncate" title={item.subject ?? ""}>
          {item.subject || "(无主题)"}
        </div>
        <div className="truncate text-mac-caption text-mac-label-secondary">
          {item.fromName || item.fromAddr || "—"}
        </div>
      </div>
      <span className="truncate text-mac-label-secondary" title={item.folderName}>
        {ROLE_LABEL[item.folderRole ?? ""] ?? item.folderName}
      </span>
      <span className="text-right tabular-nums text-mac-label-secondary" title={formatStamp(item.sentAt)}>
        {formatStamp(item.sentAt)}
      </span>
    </div>
  )

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{row}</ContextMenuTrigger>
      <ContextMenuContent className="w-48">
        {downloaded ? (
          <>
            <ContextMenuItem onSelect={() => onOpen(item)}>打开</ContextMenuItem>
            <ContextMenuItem onSelect={() => onLocate(item, "reveal")}>在文件夹中显示</ContextMenuItem>
            <ContextMenuItem onSelect={() => onLocate(item, "copy")}>复制文件路径</ContextMenuItem>
          </>
        ) : (
          <ContextMenuItem onSelect={() => onDownload(item)}>
            {failed ? "重新下载" : "下载"}
          </ContextMenuItem>
        )}
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={() => onOpenMessage(item.messageId)}>打开所属邮件</ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}

function RowButton({
  label,
  onClick,
  children
}: {
  label: string
  onClick: () => void
  children: ReactNode
}) {
  return (
    <Tip label={label}>
      <button
        type="button"
        aria-label={label}
        onClick={(event) => {
          event.stopPropagation()
          onClick()
        }}
        className="flex size-6 items-center justify-center rounded-mac-control text-mac-label-secondary transition-colors hover:bg-mac-fill-secondary hover:text-mac-label"
      >
        {children}
      </button>
    </Tip>
  )
}
