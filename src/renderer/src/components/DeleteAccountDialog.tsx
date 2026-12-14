import { CircleNotch } from "@phosphor-icons/react"
import { Button } from "@/components/ui/button"
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from "@/components/ui/alert-dialog"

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
    <AlertDialog
      open={email !== null}
      onOpenChange={(open) => {
        if (!open && !busy) onCancel()
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>删除账户</AlertDialogTitle>
          <AlertDialogDescription className="leading-relaxed">
            将删除「{email ?? ""}」在本机的邮件、附件缓存与登录凭据；服务器上的邮件不会被删除，
            MailDesk 本地归档里的副本会保留。此操作不可恢复。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Button variant="secondary" disabled={busy} onClick={onCancel}>
            取消
          </Button>
          <Button variant="destructive" disabled={busy} onClick={onConfirm}>
            {busy ? <CircleNotch className="size-3.5 animate-spin" /> : null}
            删除账户
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
