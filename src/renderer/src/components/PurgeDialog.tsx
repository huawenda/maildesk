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
    <AlertDialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open && !busy) onCancel()
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>永久删除邮件</AlertDialogTitle>
          <AlertDialogDescription className="leading-relaxed">
            将从服务器和本机永久删除「{target?.label ?? ""}」中的{countText}，此操作不可恢复。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Button variant="secondary" size="lg" disabled={busy} onClick={onCancel}>
            取消
          </Button>
          <Button variant="destructive" size="lg" disabled={busy} onClick={onConfirm}>
            {busy ? <CircleNotch className="size-3.5 animate-spin" /> : null}
            永久删除{target && target.count > 0 ? ` ${target.count} 封` : ""}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
