import { CircleNotch } from "@phosphor-icons/react"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"

/**
 * 删除账户确认：替换原生 window.confirm，明确只删本机数据，服务器邮件不动。
 */
export function DeleteAccountDialog({
  email,
  busy,
  onCancel,
  onConfirm
}: {
  email: string | null
  busy: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  return (
    <Dialog
      open={email !== null}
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
          <DialogTitle>删除账户</DialogTitle>
        </div>
        <div className="px-4 py-4">
          <DialogDescription className="text-[12.5px] leading-relaxed">
            将删除「{email ?? ""}」在本机的全部邮件、附件缓存与登录凭据；服务器上的邮件不会被删除。此操作不可恢复。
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
            删除账户
          </button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
