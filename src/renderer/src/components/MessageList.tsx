import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from "react"
import { useVirtualizer } from "@tanstack/react-virtual"
import type { Density } from "@/App"
import type { SearchScope } from "@/components/TitleBarSearch"
import { ScrollArea } from "@/components/ui/scroll-area"
import { CompactHeader } from "@/components/message-list/CompactHeader"
import { GroupHeader } from "@/components/message-list/GroupHeader"
import { SearchStatusBar, SelectionBar } from "@/components/message-list/MessageListBars"
import { EmptyList, SkeletonRows } from "@/components/message-list/MessageListStates"
import { VirtualRow } from "@/components/message-list/VirtualRow"
import { useMessageListColumns } from "@/hooks/use-message-list-columns"
import { groupByDay, groupBySize, type ListRow } from "@/lib/grouping"
import type { Message } from "@/lib/message"
import { cn } from "@/lib/utils"

const ROW_HEIGHT: Record<Density, number> = {
  // 紧凑视图是 Foxmail 式表格式单行；行高 27px（2026-12-07 用户指定）
  compact: 27,
  standard: 60
}

/** 日期分组条高度（紧凑视图全宽表格） */
const GROUP_HEIGHT = 24
/** 紧凑视图组头条上方的留白：与上一组最后一行拉开一档（2026-12-07 用户指定 8px） */
const COMPACT_GROUP_GAP = 8
/** 标准视图里组头条下方留 6px（与组内第一封 / 下一个组头）；
 *  上方不再额外加上边距——上一项自己的 6px 下间距就是组与组之间的呼吸。
 *  紧凑视图不留下方间距（2026-11-27）：组头条下方用 1px 分隔线分界，
 *  与上一组最后一行的间距改由 COMPACT_GROUP_GAP 留在组头上方（2026-12-07）。 */
const GROUP_BOTTOM_GAP = 6
/** 标准视图里邮件行之间的间距，必须和组头条到第一封邮件的 6px 一致 */
const ROW_GAP = 6

/** 没有折叠分组时的空数组：保持引用稳定，避免每次渲染都新建 Set */
const EMPTY_GROUPS: string[] = []

interface MessageListProps {
  messages: Message[]
  /** 当前文件夹 id：只有换文件夹/换过滤才把列表滚回顶部，删一封邮件不能跳回顶部 */
  folderId: string
  selectedId: string | null
  /** 多选集合（Ctrl+点击 / Ctrl+A）；selectedId 是其中的「活动行」，决定阅读器与滚动定位 */
  selectedIds?: string[]
  /** 清空多选（选择条的 ✕ 与 Esc） */
  onClearSelection?: () => void
  onSelect: (id: string, additive: boolean, range?: boolean) => void
  /** 星标列直接切换（紧凑视图每行都显示星标） */
  onToggleStar?: (id: string) => void
  /** 双击一行：为这封邮件打开（或激活）一个文档标签页 */
  onOpenTab?: (id: string) => void
  /** 右键菜单：只高亮该行，不标已读、不打开正文 */
  onContextSelect?: (id: string) => void
  /** 右键菜单：标为已读 / 未读 */
  onSetRead?: (id: string, read: boolean) => void
  /** 右键菜单：把整个当前列表标为已读（Shift+U 同效） */
  onMarkAllRead?: () => void
  /** 组头右键：把一组里的邮件整体标已读 / 未读 */
  onSetReadMany?: (ids: string[], read: boolean) => void
  /** 右键菜单：打开「移动 / 复制到文件夹」弹窗 */
  onRequestTransfer?: (mode: "move" | "copy", ids: string[]) => void
  onDeleteMany?: (ids: string[]) => void
  /** 垃圾箱里：组头「永久删除组内全部邮件」先走确认 */
  onRequestPurge?: (ids: string[], label: string) => void
  /** 组 key → 成员 id（VirtualRow 里渲染组头用） */
  groupIds?: Map<string, string[]>
  onToggleAll?: () => void
  /** 右键菜单：移动到指定文件夹 */
  onMove?: (id: string, folderId: string) => void
  /** 右键菜单：删除（垃圾箱里是永久删除） */
  onDelete?: (id: string) => void
  permanentDelete?: boolean
  /** 垃圾箱里的「复原」：移回收件箱（只有垃圾箱显示这一项） */
  onRestore?: (id: string) => void
  /** 「标为垃圾邮件」的目标文件夹；当前就在垃圾箱时为 undefined，菜单项隐藏 */
  junkFolderId?: string
  density: Density
  /** 标准视图是否显示第三行摘要（默认两行） */
  standardThreeLines: boolean
  /** 标准视图是否显示日期分组组头（紧凑始终分组） */
  groupHeadersNonCompact: boolean
  /** 组头条是否滚动吸顶 */
  stickyGroupHeaders: boolean
  /** 标准视图的日期后是否补 HH:mm（紧凑始终带时间） */
  showTimeNonCompact: boolean
  /** 搜索模式：列表里展示的是搜索结果，空状态与分组记忆都按搜索处理 */
  searching?: boolean
  /** 搜索请求进行中（与「搜索模式」区分：清空关键词后 searching 仍可能为 false） */
  searchBusy?: boolean
  /** 当前搜索范围的中文标签，用于结果条 */
  searchScopeLabel?: string
  /** 命中总数（可能大于列表里实际加载的 200 条） */
  searchTotal?: number
  /** 点「显示全部」把搜索上限从 200 提到 5000 */
  onExpandSearch?: () => void
  /** 变化时把列表滚回顶部（搜索结果换了关键词要回到第一条） */
  resetKey?: string
  /** 搜索结果里把邮件所在的文件夹显示成紧凑表格的最后一列 */
  folderNameOf?: (folderId: string) => string
  /** 搜索关键词：命中处渲染 <mark>；为空表示不在搜索态 */
  highlightQuery?: string
  highlightScope?: SearchScope
  /** 一个账户都没有：空状态要给「添加账户」的引导，而不是说文件夹为空 */
  noAccounts?: boolean
  /** 正在连接/下载：首屏没有邮件时显示同步进度，而不是「这个文件夹还是空的」 */
  syncing?: boolean
  /** 同步状态文案（SyncStatusLabel 节点，自己走时） */
  syncHint?: ReactNode
  /** 列表顶部的常驻卡片（首次同步进度），随列表一起滚动区外展示 */
  banner?: ReactNode
  loading: boolean
  /** 列表宽度（px），由标题栏下方的分隔线拖拽控制，范围 320–520 */
  width: number
  /** 挂到列表根节点上：拖动分隔线时 App 直接改它的 style.width，避免整棵树每帧重渲染 */
  paneRef?: Ref<HTMLElement>
  /** 邮件页签模式下列表会被卸载：切回文件夹时用这个值把滚动位置还回去（2026-11-27） */
  initialScrollTop?: number
  /** 每次滚动把 scrollTop 报给 App 存在 ref 里（不 setState，滚动期间不触发渲染） */
  onScrollOffset?: (top: number) => void
}

export function MessageList({
  messages,
  folderId,
  selectedId,
  selectedIds,
  onClearSelection,
  onSelect,
  onToggleStar,
  onContextSelect,
  onOpenTab,
  onSetRead,
  onMarkAllRead,
  onSetReadMany,
  onRequestTransfer,
  onDeleteMany,
  onRequestPurge,
  onMove,
  onDelete,
  permanentDelete,
  onRestore,
  junkFolderId,
  density,
  standardThreeLines,
  groupHeadersNonCompact,
  stickyGroupHeaders,
  showTimeNonCompact,
  searching = false,
  searchBusy = false,
  searchScopeLabel,
  searchTotal,
  onExpandSearch,
  resetKey,
  folderNameOf,
  noAccounts = false,
  syncing = false,
  syncHint,
  banner,
  highlightQuery,
  highlightScope,
  loading,
  width,
  paneRef,
  initialScrollTop = 0,
  onScrollOffset
}: MessageListProps) {
  const scrollRef = useRef<HTMLDivElement>(null)
  // 紧凑视图里被收起的分组（存组 key，如 group-today），按文件夹分别记：来回切文件夹时各自的折叠状态还在
  const [collapsedByFolder, setCollapsedByFolder] = useState<Record<string, string[]>>({})
  // 搜索结果的折叠状态单独记一份，不污染文件夹自己的组
  const collapseKey = searching ? "__search__" : folderId
  const collapsedGroups = collapsedByFolder[collapseKey] ?? EMPTY_GROUPS
  const compact = density === "compact"
  // 分组口径：点紧凑列头的「日期 / 大小」切换，默认按日期
  const [groupBy, setGroupBy] = useState<"date" | "size">("date")
  // 分组同时决定排序方向：同一个列头反复点会在降序 / 升序之间切换
  const [groupDir, setGroupDir] = useState<"asc" | "desc">("desc")
  const pickGroup = (key: "date" | "size") => {
    if (groupBy === key) {
      setGroupDir((current) => (current === "desc" ? "asc" : "desc"))
    } else {
      setGroupBy(key)
      setGroupDir("desc")
    }
  }
  // 搜索结果是跨文件夹的：紧凑视图在表格最后补一列「文件夹」，普通文件夹视图不显示
  const showFolder = compact && searching
  // 多选集合：行底色不看 selectedId（活动行），否则 Ctrl+A 只会亮一行
  const selectedSet = useMemo(() => new Set(selectedIds ?? []), [selectedIds])

  // 滚动位置要跨「邮件页签 ↔ 文件夹页签」保留：页签模式下列表被卸载，scrollTop 会丢。
  // 这里只把值报给 App 存进 ref（不 setState），滚动过程中不触发渲染。
  const onScrollOffsetRef = useRef(onScrollOffset)
  onScrollOffsetRef.current = onScrollOffset
  useEffect(() => {
    const element = scrollRef.current
    if (!element) return
    const report = () => onScrollOffsetRef.current?.(element.scrollTop)
    element.addEventListener("scroll", report, { passive: true })
    return () => element.removeEventListener("scroll", report)
  }, [])

  // 换文件夹 / 换过滤条件回到顶部；不能依赖 messages[0].id —— 删掉第一封也会变，
  // 那样每删一封列表就跳回顶部（用户实测反馈）。折叠状态不在这里清，按文件夹各记各的
  useLayoutEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 })
  }, [folderId, resetKey])

  // 挂载时（从邮件页签切回文件夹）还原上次的滚动位置：页签模式下列表被卸载，scrollTop 会丢。
  // 必须排在「回到顶部」之后、用 layout effect 先定位再绘制，否则会先闪一帧顶部。
  const initialScrollRef = useRef(initialScrollTop)
  initialScrollRef.current = initialScrollTop
  useLayoutEffect(() => {
    const top = initialScrollRef.current
    const element = scrollRef.current
    if (!element || top <= 0) return
    element.scrollTop = top
    // 虚拟列表挂载后还会按测量结果校正一次，下一帧再兜一次
    const id = requestAnimationFrame(() => {
      if (element.isConnected && Math.abs(element.scrollTop - top) > 1) element.scrollTop = top
    })
    return () => cancelAnimationFrame(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 列宽、滚动条 gutter、日期列周几：都在 useMessageListColumns 里（表头/行共用同一份 cols）
  const { cols, headerRef, gutter, resizingCol, dateWithWeekday, startColResize, resetCol } =
    useMessageListColumns({
      compact,
      width,
      messageCount: messages.length,
      searching,
      scrollRef
    })

  const toggleGroup = useCallback(
    (key: string) => {
      setCollapsedByFolder((current) => {
        const groups = current[collapseKey] ?? []
        const next = groups.includes(key) ? groups.filter((item) => item !== key) : [...groups, key]
        return { ...current, [collapseKey]: next }
      })
    },
    [collapseKey]
  )

  // 标准视图的行高跟着「两行 / 三行」设置走
  const rowHeight = density === "standard" ? (standardThreeLines ? 72 : 60) : ROW_HEIGHT[density]
  const showSnippet = !compact && standardThreeLines
  const grouped = compact || groupHeadersNonCompact
  const groupRowHeight = compact ? GROUP_HEIGHT + COMPACT_GROUP_GAP : GROUP_HEIGHT + GROUP_BOTTOM_GAP
  // 行高是内容高度，槽位再额外加行间距；紧凑视图是表格，不加
  const rowSlot = compact ? rowHeight : rowHeight + ROW_GAP

  // 分组：紧凑始终分组；标准视图由设置决定
  const collapsedSet = useMemo(() => new Set(collapsedGroups), [collapsedGroups])
  const rows = useMemo<ListRow[]>(() => {
    // 置顶：带 starred 标记的邮件单独成组排在最前，组头固定叫「置顶」，不再混进日期/大小分组
    const pinned = grouped ? messages.filter((message) => message.starred) : []
    const rest = pinned.length ? messages.filter((message) => !message.starred) : messages
    const base: ListRow[] = grouped
      ? groupBy === "size"
        ? groupBySize(rest, collapsedSet, groupDir)
        : groupByDay(rest, collapsedSet, groupDir)
      : rest.map((message) => ({ kind: "message", key: message.id, message }))
    if (pinned.length === 0) return base
    const head: ListRow[] = [{ kind: "group", key: "group-pinned", label: "置顶", count: pinned.length }]
    if (!collapsedSet.has("group-pinned")) {
      for (const message of pinned) head.push({ kind: "message", key: message.id, message })
    }
    return [...head, ...base]
  }, [grouped, groupBy, groupDir, messages, collapsedSet])

  // 组头右键用的成员 id：按当前分组口径重跑一遍（不受折叠影响），「置顶」组单独算
  const groupIds = useMemo(() => {
    const map = new Map<string, string[]>()
    if (!grouped) return map
    const pinned = messages.filter((message) => message.starred)
    const rest = pinned.length ? messages.filter((message) => !message.starred) : messages
    const all = groupBy === "size" ? groupBySize(rest, new Set<string>(), groupDir) : groupByDay(rest, new Set<string>(), groupDir)
    let current: string | null = null
    for (const row of all) {
      if (row.kind === "group") {
        current = row.key
        map.set(current, [])
      } else if (current) {
        map.get(current)?.push(row.message.id)
      }
    }
    if (pinned.length) map.set("group-pinned", pinned.map((message) => message.id))
    return map
  }, [grouped, groupBy, groupDir, messages])

  /** 组头「展开/折叠所有组」：有任意一组是折叠的，就先全部展开 */
  const toggleAllGroups = useCallback(() => {
    const anyCollapsed = Array.from(groupIds.keys()).some((key) => collapsedSet.has(key))
    setCollapsedByFolder((current) => ({
      ...current,
      [collapseKey]: anyCollapsed ? [] : Array.from(groupIds.keys())
    }))
  }, [collapseKey, collapsedSet, groupIds])

  // 每个组头条在滚动内容里的起点，用于吸顶时判断「当前是哪一组」
  const groupAnchors = useMemo(() => {
    const anchors: { key: string; label: string; count: number; start: number }[] = []
    if (!grouped) return anchors
    let top = 0
    for (const row of rows) {
      if (row.kind === "group") anchors.push({ key: row.key, label: row.label, count: row.count, start: top })
      top += row.kind === "group" ? groupRowHeight : rowSlot
    }
    return anchors
  }, [grouped, rows, groupRowHeight, rowSlot])

  const [stickyGroup, setStickyGroup] = useState<(typeof groupAnchors)[number] | null>(null)
  const stickyKeyRef = useRef<string | null>(null)

  useEffect(() => {
    const element = scrollRef.current
    if (!element) return
    if (!grouped || !stickyGroupHeaders) {
      stickyKeyRef.current = null
      setStickyGroup(null)
      return
    }
    const update = () => {
      const top = element.scrollTop
      let active: (typeof groupAnchors)[number] | null = null
      for (const anchor of groupAnchors) {
        if (anchor.start <= top + 2) active = anchor
        else break
      }
      // 组头条本身还在视口里时不重复画一条；滚过去之后才吸顶
      // （紧凑视图组头条上方有 COMPACT_GROUP_GAP，阈值跟着加上，避免吸顶条和静态条错位）
      const next = active && top > active.start + (compact ? COMPACT_GROUP_GAP : 0) + 2 ? active : null
      const nextKey = next?.key ?? null
      if (nextKey !== stickyKeyRef.current) {
        stickyKeyRef.current = nextKey
        setStickyGroup(next)
      }
    }
    update()
    element.addEventListener("scroll", update, { passive: true })
    return () => element.removeEventListener("scroll", update)
  }, [groupAnchors, grouped, stickyGroupHeaders, compact])

  // 这三个函数必须稳定：inline 箭头函数每次渲染都是新对象，virtualizer 会因此重跑
  // 内部 effect / 测量，滚动时额外掉帧
  const getScrollElement = useCallback(() => scrollRef.current, [])
  const estimateSize = useCallback(
    (index: number) => (rows[index]?.kind === "group" ? groupRowHeight : rowSlot),
    [rows, groupRowHeight, rowSlot]
  )
  const getItemKey = useCallback((index: number) => rows[index]?.key ?? index, [rows])

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement,
    estimateSize,
    overscan: 10,
    getItemKey
  })

  // 视图切换后行高变化，必须重新测量（PRD FR-03.2）
  useEffect(() => {
    virtualizer.measure()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rowHeight])

  // 挂载时不再「滚动到选中项」：位置已经在上面的 layout effect 里定好了，
  // 再滚一次会把用户原来那一屏顶掉（从邮件页签切回列表时选中项常常早就滚出视野）。
  const prevSelectedRef = useRef<string | null>(null)
  useEffect(() => {
    const previous = prevSelectedRef.current
    prevSelectedRef.current = selectedId
    if (previous === null) return
    const index = rows.findIndex((item) => item.kind === "message" && item.message.id === selectedId)
    if (index >= 0) virtualizer.scrollToIndex(index, { align: "auto" })
    // 选中项变化时才滚动，避免每次渲染都强制归位
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId])

  return (
    <section ref={paneRef} className="flex shrink-0 flex-col bg-card" style={{ width }}>
      {/* 紧凑视图是 Foxmail 式表格：列头固定（不随列表滚动），标准视图仍是卡片行，不加列头。
          列头只看「有没有数据」，不能看 loading —— 刷新时卸载列头会让内容整体上移 28px，表现成闪烁 */}
      {compact && messages.length > 0 ? (
        <CompactHeader
          headerRef={headerRef}
          cols={cols}
          gutter={gutter}
          resizingCol={resizingCol}
          groupBy={groupBy}
          groupDir={groupDir}
          showFolder={showFolder}
          onStartColResize={startColResize}
          onResetCol={resetCol}
          onPickGroup={pickGroup}
        />
      ) : null}

      {searching ? (
        <SearchStatusBar
          searchBusy={searchBusy}
          searchTotal={searchTotal}
          loadedCount={messages.length}
          searchScopeLabel={searchScopeLabel}
          onExpandSearch={onExpandSearch}
        />
      ) : null}

      {selectedIds && selectedIds.length > 1 ? (
        <SelectionBar
          selectedIds={selectedIds}
          onSetReadMany={onSetReadMany}
          onRequestTransfer={onRequestTransfer}
          onDeleteMany={onDeleteMany}
          onClearSelection={onClearSelection}
        />
      ) : null}

      {/* 标准视图：列表顶部留 6px，避免第一个组头贴住上方横线（2026-11-27）。
          必须紧挨滚动容器、排在多选条与搜索条之后：否则多选条弹出时组头会直接贴住它的下边框
          （2026-12-07 用户反馈「工具条与组头挤压」）。放在滚动容器外面，不动虚拟滚动的坐标系与吸顶锚点。 */}
      {banner ? <div className="shrink-0 px-2 pt-2">{banner}</div> : null}
      {compact ? null : <div className="h-1.5 shrink-0" aria-hidden />}

      <ScrollArea
        className="min-h-0 flex-1"
        viewportRef={scrollRef}
        viewportProps={{
          role: "listbox",
          "aria-multiselectable": "true",
          tabIndex: 0,
          "data-maildesk-list": "",
          "aria-label": "邮件列表",
          "aria-activedescendant": selectedId ? `msg-${selectedId}` : undefined,
          // 焦点在阅读器 iframe 里时（点过正文或只滚了列表没点），列表的按键会全部送进 iframe：
          // 滚轮 / 按下列表时把焦点收回列表容器，Delete / Esc / Ctrl+A 才落在列表上
          onPointerDown: () => {
            if (document.activeElement instanceof HTMLIFrameElement) {
              scrollRef.current?.focus({ preventScroll: true })
            }
          },
          onWheel: () => {
            if (document.activeElement instanceof HTMLIFrameElement) {
              scrollRef.current?.focus({ preventScroll: true })
            }
          }
        }}
        viewportClassName={cn(
          "pb-2 outline-none focus-visible:ring-1 focus-visible:ring-primary/40 focus-visible:ring-inset",
          compact ? "px-0" : "px-2"
        )}
      >
        {/* 刷新已有数据时不换成骨架屏：骨架会把滚动容器内容清空，滚动位置随之归零 */}
        {loading && messages.length === 0 && !syncing ? (
          <SkeletonRows rowHeight={rowHeight} compact={compact} />
        ) : messages.length === 0 ? (
          <EmptyList searching={searching} noAccounts={noAccounts} syncing={syncing} syncHint={syncHint} />
        ) : (
          <>
            {/* 吸顶组头条：高度 0 的 sticky 容器 + 绝对定位的实心条，不参与滚动高度 */}
            <div className="sticky top-0 z-10 h-0" aria-hidden={stickyGroup ? undefined : true}>
              {stickyGroup ? (
                <div className={cn("absolute inset-x-0 top-0 bg-card", !compact && "px-2")}>
                  <div className="h-6">
                    <GroupHeader
                      label={stickyGroup.label}
                      count={stickyGroup.count}
                      compact={compact}
                      floating
                      collapsed={collapsedSet.has(stickyGroup.key)}
                      onToggle={() => toggleGroup(stickyGroup.key)}
                      ids={groupIds.get(stickyGroup.key) ?? []}
                      onToggleAll={toggleAllGroups}
                      onSetReadMany={onSetReadMany}
                      onDeleteMany={onDeleteMany}
                      onRequestPurge={onRequestPurge}
                      onRequestTransfer={onRequestTransfer}
                      permanentDelete={permanentDelete}
                    />
                  </div>
                </div>
              ) : null}
            </div>
            <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map((row) => {
              const item = rows[row.index]
              if (!item) return null
              return (
                <VirtualRow
                  key={item.key}
                  item={item}
                  start={row.start}
                  height={item.kind === "group" ? groupRowHeight : rowSlot}
                  compact={compact}
                  density={density}
                  cols={cols}
                  selected={
                    item.kind === "message" &&
                    (selectedIds && selectedIds.length > 0
                      ? selectedSet.has(item.message.id)
                      : item.message.id === selectedId)
                  }
                  collapsed={collapsedSet.has(item.key)}
                  showSnippet={showSnippet}
                  dateWithWeekday={dateWithWeekday}
                  showTime={showTimeNonCompact}
                  folderName={showFolder && item.kind === "message" ? folderNameOf?.(item.message.folderId) : undefined}
                  highlightQuery={highlightQuery}
                  highlightScope={highlightScope}
                  onSelect={onSelect}
                  onToggleStar={onToggleStar}
                  onSetRead={onSetRead}
                  onMarkAllRead={onMarkAllRead}
                  onSetReadMany={onSetReadMany}
                  onDeleteMany={onDeleteMany}
                  onRequestPurge={onRequestPurge}
                  selectedIds={selectedIds}
                  groupIds={groupIds}
                  onToggleAll={toggleAllGroups}
                  onMove={onMove}
                  onRequestTransfer={onRequestTransfer}
                  onDelete={onDelete}
                  permanentDelete={permanentDelete}
                  onRestore={onRestore}
                  junkFolderId={junkFolderId}
                  onToggleGroup={toggleGroup}
                  onContextSelect={onContextSelect}
                  onOpenTab={onOpenTab}
                />
              )
            })}
            </div>
          </>
        )}
      </ScrollArea>
    </section>
  )
}
