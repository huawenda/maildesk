import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { useVirtualizer } from "@tanstack/react-virtual"
import { Check, Paperclip, X } from "@phosphor-icons/react"
import type {
  Account,
  AttachmentBatchItem,
  AttachmentBatchState,
  AttachmentListItem
} from "@shared/types"
import { Button } from "@/components/ui/button"
import { Empty, EmptyContent, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { DevAttachmentsPanel } from "@/components/DevAttachmentsPanel"
import { AttachmentRow } from "@/components/attachments/AttachmentRow"
import { AttachmentsFooter } from "@/components/attachments/AttachmentsFooter"
import { AttachmentsHeader } from "@/components/attachments/AttachmentsHeader"
import { AttachmentsRemoveDialog } from "@/components/attachments/AttachmentsRemoveDialog"
import { useAttachmentColumns } from "@/hooks/use-attachment-columns"
import { useAttachments, type AttachmentSort } from "@/hooks/use-attachments"
import { ROW_HEIGHT, ROW_LAYOUT } from "@/lib/attachment-columns"
import { attachmentRowStatus } from "@/lib/attachment-status"
import {
  pruneSelection,
  selectAll,
  selectOnly,
  selectRange,
  toggleSelection
} from "@/lib/attachment-selection"
import { isTypingTarget, normalizeHotkey } from "@/lib/hotkeys"
import { mail } from "@/lib/ipc"
import { cn } from "@/lib/utils"

const STATUS_ITEMS: { value: "all" | "downloaded" | "downloading" | "missing"; label: string }[] = [
  { value: "all", label: "全部" },
  { value: "downloaded", label: "已下载" },
  { value: "downloading", label: "下载中" },
  { value: "missing", label: "未下载" }
]

function friendlyError(error: string | undefined): string {
  if (!error) return "下载失败，请稍后重试"
  if (error.startsWith("network:")) return "网络未连接，请稍后重试"
  if (error.startsWith("not-found:")) return "邮件或附件已不存在"
  return error.replace(/^[a-z-]+:\s*/i, "")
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
    page,
    pageSize,
    pageCount,
    setPage,
    loading,
    failed,
    notice,
    setNotice,
    progress,
    live,
    refresh,
    markItemRemoved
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

  // 翻页后回到列表顶部，不沿用上一页的滚动位置
  useEffect(() => {
    const element = scrollRef.current
    savedScroll.current = 0
    if (element) element.scrollTop = 0
  }, [page])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(null), 3200)
    return () => window.clearTimeout(timer)
  }, [notice, setNotice])

  // 列宽：表头与行共用，拖动分隔线 / 窗口变窄自动收列都在 useAttachmentColumns 里
  const { cols, headerRef, resizingCol, startColResize, resetCol } = useAttachmentColumns()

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
  }, [status, folderId, sort, direction, query, page])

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
        // 批量运行中也可以重新选择；任务进行时批量操作按钮自动禁用
        setSelectedIds([])
        setAnchorId(null)
      }
    }
    window.addEventListener("keydown", onKeyDown, true)
    return () => window.removeEventListener("keydown", onKeyDown, true)
  }, [active, order, selectedIds])

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds])
  const selectedRows = useMemo(
    () =>
      items
        .filter((item) => selectedSet.has(item.id))
        .map((item) => ({ item, status: attachmentRowStatus(item, live[item.id]) })),
    [items, selectedSet, live]
  )
  // 三个动作只把当前具备资格的项交给主进程（主进程仍会再校验一次，防止状态在点击瞬间变化）
  const downloadTargets = useMemo(
    () =>
      selectedRows
        .filter(
          ({ status }) =>
            status !== "downloaded" &&
            status !== "queued" &&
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
        // 任务真正开始后收起选择条，恢复筛选与状态切换（2026-12-18 用户要求）
        setSelectedIds([])
        setAnchorId(null)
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
        {selectedRows.length > 0 ? (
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

      {import.meta.env.DEV ? <DevAttachmentsPanel /> : null}

      <AttachmentsHeader
        headerRef={headerRef}
        cols={cols}
        resizingCol={resizingCol}
        sort={sort}
        direction={direction}
        onStartColResize={startColResize}
        onResetCol={resetCol}
        onToggleSort={toggleSort}
      />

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
                  status={attachmentRowStatus(item, live[item.id])}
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

      <AttachmentsFooter
        total={total}
        pageSize={pageSize}
        page={page}
        pageCount={pageCount}
        loading={loading}
        notice={notice}
        onPageChange={setPage}
      />

      <AttachmentsRemoveDialog
        items={removeConfirm}
        onCancel={() => setRemoveConfirm(null)}
        onConfirm={(items) => {
          setRemoveConfirm(null)
          void startBatch("remove", items)
        }}
      />
    </div>
  )
}

