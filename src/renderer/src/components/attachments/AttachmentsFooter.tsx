import { Button } from "@/components/ui/button"

export function AttachmentsFooter({
  total,
  pageSize,
  page,
  pageCount,
  loading,
  notice,
  onPageChange
}: {
  total: number
  pageSize: number
  page: number
  pageCount: number
  loading: boolean
  notice: string | null
  onPageChange: (next: number) => void
}) {
  return (
    <div className="flex h-7 shrink-0 items-center gap-3 border-t border-table-line px-4 text-mac-caption text-mac-label-secondary">
      <span className="shrink-0 tabular-nums">
        共 {total} 条 · 每页 {pageSize} 条
      </span>
      {notice ? <span className="min-w-0 flex-1 truncate">{notice}</span> : <span className="flex-1" />}
      <div className="flex shrink-0 items-center gap-1">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-6 rounded-md px-2"
          disabled={page <= 0 || loading}
          onClick={() => onPageChange(page - 1)}
        >
          上一页
        </Button>
        <span className="min-w-[4.5rem] text-center tabular-nums">
          第 {page + 1} / {pageCount} 页
        </span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-6 rounded-md px-2"
          disabled={page >= pageCount - 1 || loading}
          onClick={() => onPageChange(page + 1)}
        >
          下一页
        </Button>
      </div>
    </div>
  )
}
