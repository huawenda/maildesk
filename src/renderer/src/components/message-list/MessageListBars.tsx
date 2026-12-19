import { X } from "@phosphor-icons/react"
import { Tip } from "@/components/ui/tooltip"

/** 搜索状态条：把「搜索中 / 找到多少 / 范围 / 截断」说清楚（2026-12-03）。 */
export function SearchStatusBar({
  searchBusy,
  searchTotal,
  loadedCount,
  searchScopeLabel,
  onExpandSearch
}: {
  searchBusy: boolean
  searchTotal?: number
  loadedCount: number
  searchScopeLabel?: string
  onExpandSearch?: () => void
}) {
  const total = searchTotal ?? loadedCount
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex h-7 shrink-0 items-center gap-2 border-b border-table-line bg-card px-3 text-mac-caption text-mac-label-secondary"
    >
      {searchBusy ? (
        <span>搜索中…</span>
      ) : (
        <span>
          找到 <span className="font-medium tabular-nums text-foreground">{total}</span> 封 ·{" "}
          {searchScopeLabel ?? "全部"}
        </span>
      )}
      {!searchBusy && total > loadedCount ? (
        <span className="flex items-center gap-2">
          <span className="text-warning">已显示前 {loadedCount} 封</span>
          {onExpandSearch ? (
            <button
              type="button"
              onClick={onExpandSearch}
              className="rounded px-1.5 py-0.5 text-mac-subheadline text-mac-accent transition-colors hover:bg-mac-accent/10"
            >
              显示全部 {total} 封
            </button>
          ) : null}
        </span>
      ) : null}
    </div>
  )
}

/** 多选条：把「选了几封、能做什么、怎么退出」放在列表顶部，避免盲删（2026-12-03）。 */
export function SelectionBar({
  selectedIds,
  onSetReadMany,
  onRequestTransfer,
  onDeleteMany,
  onClearSelection
}: {
  selectedIds: string[]
  onSetReadMany?: (ids: string[], read: boolean) => void
  onRequestTransfer?: (mode: "move" | "copy", ids: string[]) => void
  onDeleteMany?: (ids: string[]) => void
  onClearSelection?: () => void
}) {
  return (
    <div className="flex h-8 shrink-0 items-center gap-2 border-b border-table-line bg-card px-2 text-mac-subheadline">
      <span className="font-medium tabular-nums">已选择 {selectedIds.length} 封</span>
      <div className="ml-auto flex items-center gap-1">
        {onSetReadMany ? (
          <button
            type="button"
            onClick={() => onSetReadMany(selectedIds, true)}
            className="h-6 rounded-md px-2 text-muted-foreground transition-colors hover:bg-row-hover hover:text-foreground"
          >
            标为已读
          </button>
        ) : null}
        {onRequestTransfer ? (
          <button
            type="button"
            onClick={() => onRequestTransfer("move", selectedIds)}
            className="h-6 rounded-md px-2 text-muted-foreground transition-colors hover:bg-row-hover hover:text-foreground"
          >
            移动到…
          </button>
        ) : null}
        {onDeleteMany ? (
          <button
            type="button"
            onClick={() => onDeleteMany(selectedIds)}
            className="h-6 rounded-md px-2 text-destructive transition-colors hover:bg-destructive/10"
          >
            删除
          </button>
        ) : null}
        <Tip label="取消选择 (Esc)">
          <button
            type="button"
            aria-label="取消选择"
            onClick={onClearSelection}
            className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-row-hover hover:text-foreground"
          >
            <X className="size-3.5" />
          </button>
        </Tip>
      </div>
    </div>
  )
}
