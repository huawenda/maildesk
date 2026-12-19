import type { AttachmentBatchItem } from "@shared/types"
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"

export function AttachmentsRemoveDialog({
  items,
  onCancel,
  onConfirm
}: {
  /** 待确认的批量删除目标；null 时弹窗关闭 */
  items: AttachmentBatchItem[] | null
  onCancel: () => void
  onConfirm: (items: AttachmentBatchItem[]) => void
}) {
  return (
    <AlertDialog
      open={items !== null}
      onOpenChange={(open) => {
        if (!open) onCancel()
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>删除 {items?.length ?? 0} 个附件的本地副本？</AlertDialogTitle>
          <AlertDialogDescription className="leading-relaxed">
            已另存到其他位置的文件不受影响
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Button variant="secondary" onClick={onCancel}>
            取消
          </Button>
          <Button
            variant="destructive"
            onClick={() => {
              if (items) onConfirm(items)
            }}
          >
            删除本地副本
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
