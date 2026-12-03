import { CircleNotch } from "@phosphor-icons/react"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"

export interface PurgeTarget {
  /** 侧栏文件夹名或分组标题，用于确认文案 */
  label: string
  count: number
}

/**
 * 永久删除确认：清空回收站、永久删除某个分组时使用。
 * 普通文件夹的「清空」仍走 EmptyFolderDialog（只是移到已删除，可恢复）。
 */
export function PurgeDialog({
  target,
  busy,
  onCancel,
  onConfirm
}: {
  target: PurgeTarget | null
  busy: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  const countText = target && target.count > 0 ? `${target.count} 封邮件` : "全部邮件"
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
          <DialogTitle>永久删除邮件</DialogTitle>
        </div>
        <div className="px-4 py-4">
          <DialogDescription className="text-[12.5px] leading-relaxed">
            将从服务器和本机永久删除「{target?.label ?? ""}」中的{countText}，此操作不可恢复。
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
            disabled={busy}
            onClick={onConfirm}
            className="flex h-8 items-center gap-1.5 rounded-lg bg-destructive px-3.5 text-[12.5px] font-medium text-destructive-foreground transition-opacity hover:opacity-90 disabled:opacity-40"
          >
            {busy ? <CircleNotch className="size-3.5 animate-spin" /> : null}
            永久删除{target && target.count > 0 ? ` ${target.count} 封` : ""}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
