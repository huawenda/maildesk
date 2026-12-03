import { CircleNotch } from "@phosphor-icons/react"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"

export interface EmptyFolderTarget {
  id: string
  label: string
  total: number
}

/**
 * 清空文件夹确认（普通文件夹）：把邮件全部移到「已删除」，可在回收站恢复。
 * 已删除文件夹仍走原有的「清空已删除邮件」，不经过这个弹窗。
 */
export function EmptyFolderDialog({
  target,
  busy,
  onCancel,
  onConfirm
}: {
  target: EmptyFolderTarget | null
  busy: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open && !busy) onCancel()
      }}
    >
      <DialogContent
        showCloseButton={false}
        blockOutsideClose={busy}
        onEscapeKeyDown={(event) => {
          if (busy) event.preventDefault()
        }}
        className="w-[min(440px,calc(100vw-48px))]"
      >
        <div className="flex h-12 shrink-0 items-center border-b border-table-line px-4">
          <DialogTitle>移到已删除</DialogTitle>
        </div>
        <div className="px-4 py-4">
          <DialogDescription className="text-[12.5px] leading-relaxed">
            将把「{target?.label ?? ""}」中的
            {target && target.total > 0 ? ` ${target.total} 封邮件` : "全部邮件"}
            移到「已删除」，需要时可以在回收站里恢复。
          </DialogDescription>
        </div>
        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-table-line px-4 py-3">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="h-8 rounded-lg px-3 text-[12.5px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
          >
            取消
          </button>
          <button
            type="button"
            disabled={busy || !target || target.total === 0}
            onClick={onConfirm}
            className="flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-[12.5px] font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-40"
          >
            {busy ? <CircleNotch className="size-3.5 animate-spin" /> : null}
            移到已删除
          </button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
