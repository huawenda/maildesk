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
    <AlertDialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open && !busy) onCancel()
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>移到已删除</AlertDialogTitle>
          <AlertDialogDescription className="leading-relaxed">
            将把「{target?.label ?? ""}」中的
            {target && target.total > 0 ? ` ${target.total} 封邮件` : "全部邮件"}
            移到「已删除」，需要时可以在回收站里恢复。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Button variant="secondary" size="lg" disabled={busy} onClick={onCancel}>
            取消
          </Button>
          <Button
            variant="default"
            size="lg"
            disabled={busy || !target || target.total === 0}
            onClick={onConfirm}
          >
            {busy ? <CircleNotch className="size-3.5 animate-spin" /> : null}
            移到已删除
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
