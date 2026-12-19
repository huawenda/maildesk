import { memo } from "react"
import type { Density } from "@/App"
import type { SearchScope } from "@/components/TitleBarSearch"
import { MessageContextMenu } from "@/components/MessageContextMenu"
import { GroupHeader } from "@/components/message-list/GroupHeader"
import { MessageRow } from "@/components/message-list/MessageRow"
import {
  ContextMenu,
  ContextMenuTrigger
} from "@/components/ui/context-menu"
import type { ListRow } from "@/lib/grouping"
import type { CompactCols } from "@/lib/message-list-cols"
import { cn } from "@/lib/utils"

/**
 * 虚拟列表的一行。必须 memo：滚动时 virtualizer 每帧触发父组件重渲染，
 * 之前每一行都会连带重渲染 Radix ContextMenu 子树 + 整块邮件行，实测一次 scroll
 * 回调 150–200ms（Chrome 的 `[Violation] 'scroll' handler took …`）。
 * 这里只在 props 真的变化时重绘，滚动时同一行直接跳过。
 */
export const VirtualRow = memo(function VirtualRow({
  item,
  start,
  height,
  compact,
  density,
  cols,
  selected,
  collapsed,
  showSnippet,
  dateWithWeekday,
  showTime,
  folderName,
  highlightQuery,
  highlightScope,
  onSelect,
  onToggleStar,
  onSetRead,
  onMarkAllRead,
  onSetReadMany,
  onRequestTransfer,
  onDeleteMany,
  onRequestPurge,
  selectedIds,
  groupIds,
  onToggleAll,
  onMove,
  onDelete,
  permanentDelete,
  onRestore,
  junkFolderId,
  onToggleGroup,
  onContextSelect,
  onOpenTab
}: {
  item: ListRow
  start: number
  height: number
  compact: boolean
  density: Density
  cols: CompactCols
  selected: boolean
  collapsed: boolean
  showSnippet: boolean
  dateWithWeekday: boolean
  showTime: boolean
  folderName?: string
  highlightQuery?: string
  highlightScope?: SearchScope
  onSelect: (id: string, additive: boolean, range?: boolean) => void
  onToggleStar?: (id: string) => void
  onSetRead?: (id: string, read: boolean) => void
  onMarkAllRead?: () => void
  /** 组头右键：把一组里的邮件整体标已读 / 未读 */
  onSetReadMany?: (ids: string[], read: boolean) => void
  /** 右键菜单：打开「移动 / 复制到文件夹」弹窗 */
  onRequestTransfer?: (mode: "move" | "copy", ids: string[]) => void
  onDeleteMany?: (ids: string[]) => void
  /** 垃圾箱里：组头「永久删除组内全部邮件」先走确认 */
  onRequestPurge?: (ids: string[], label: string) => void
  /** 右键转移要带上整个多选集合，而不是只带被点的那封 */
  selectedIds?: string[]
  /** 组 key → 成员 id（VirtualRow 里渲染组头用） */
  groupIds?: Map<string, string[]>
  onToggleAll?: () => void
  onMove?: (id: string, folderId: string) => void
  onDelete?: (id: string) => void
  permanentDelete?: boolean
  onRestore?: (id: string) => void
  junkFolderId?: string
  onToggleGroup: (key: string) => void
  onContextSelect?: (id: string) => void
  onOpenTab?: (id: string) => void
}) {
  if (item.kind === "group") {
    return (
      <div
        className={cn(
          "absolute inset-x-0 top-0",
          // 紧凑视图组头条上方留一档间距；标准视图的间距留在下方
          compact ? "pt-1.5" : "pb-1.5"
        )}
        style={{ height, transform: `translateY(${start}px)` }}
      >
        <GroupHeader
          label={item.label}
          count={item.count}
          compact={compact}
          collapsed={collapsed}
          onToggle={() => onToggleGroup(item.key)}
          ids={groupIds?.get(item.key) ?? []}
          onToggleAll={onToggleAll}
          onSetReadMany={onSetReadMany}
          onDeleteMany={onDeleteMany}
          onRequestPurge={onRequestPurge}
          onRequestTransfer={onRequestTransfer}
          permanentDelete={permanentDelete}
        />
      </div>
    )
  }
  return (
    <ContextMenu onOpenChange={(open) => open && onContextSelect?.(item.message.id)}>
      <ContextMenuTrigger asChild>
        <div
          className={cn("absolute inset-x-0 top-0", compact ? "" : "pb-1.5")}
          style={{ height, transform: `translateY(${start}px)` }}
        >
          <MessageRow
            message={item.message}
            selected={selected}
            density={density}
            cols={cols}
            showSnippet={showSnippet}
            dateWithWeekday={dateWithWeekday}
            showTime={showTime}
            folderName={folderName}
            highlightQuery={highlightQuery}
            highlightScope={highlightScope}
            onSelect={onSelect}
            onToggleStar={onToggleStar}
            onSetRead={onSetRead}
            onOpenTab={onOpenTab}
          />
        </div>
      </ContextMenuTrigger>
      <MessageContextMenu
        message={item.message}
        onRequestTransfer={(mode) =>
          onRequestTransfer?.(
            mode,
            selectedIds && selectedIds.length > 1 && selectedIds.includes(item.message.id)
              ? selectedIds
              : [item.message.id]
          )
        }
        junkFolderId={junkFolderId}
        permanentDelete={permanentDelete}
        onSetRead={onSetRead}
        onMarkAllRead={onMarkAllRead}
        onToggleStar={onToggleStar}
        onMove={onMove}
        onDelete={onDelete}
        onRestore={onRestore}
      />
    </ContextMenu>
  )
})
