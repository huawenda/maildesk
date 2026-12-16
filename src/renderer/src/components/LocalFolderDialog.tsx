import { useEffect, useRef, useState } from "react"
import { Spinner } from "@/components/ui/spinner"
import type { Folder } from "@shared/types"
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { describeIpcError, mail } from "@/lib/ipc"

export interface LocalFolderAction {
  mode: "rename" | "delete"
  folder: Folder
}

/**
 * 本地文件夹的重命名 / 删除。
 * 重命名只改本机库；删除会连同文件夹里的邮件一起清掉（仅本机，不可恢复）。
 */
export function LocalFolderDialog({
  action,
  onClose,
  onDone
}: {
  action: LocalFolderAction | null
  onClose: () => void
  onDone: (action: LocalFolderAction) => void
}) {
  const [name, setName] = useState("")
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!action) return
    setName(action.folder.name)
    setNote(null)
    setBusy(false)
    if (action.mode === "rename") {
      const timer = window.setTimeout(() => {
        inputRef.current?.focus()
        inputRef.current?.select()
      }, 60)
      return () => window.clearTimeout(timer)
    }
  }, [action])

  const submit = async () => {
    if (!action || busy) return
    setBusy(true)
    setNote(null)
    try {
      if (action.mode === "rename") {
        const label = name.trim()
        if (!label) {
          setNote("文件夹名不能为空")
          return
        }
        await mail.folders.renameLocal(action.folder.id, label)
      } else {
        await mail.folders.deleteLocal(action.folder.id)
      }
      onDone(action)
      onClose()
    } catch (error) {
      setNote(describeIpcError(error))
    } finally {
      setBusy(false)
    }
  }

  // 删除走 macOS Alert 窄面板（与永久删除邮件同款）；重命名仍用常规 Dialog
  if (action?.mode === "delete") {
    const folder = action.folder
    return (
      <AlertDialog
        open
        onOpenChange={(open) => {
          if (!open && !busy) onClose()
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除文件夹</AlertDialogTitle>
            <AlertDialogDescription className="leading-relaxed">
              将删除「{folder.name}」以及其中的{" "}
              {folder.totalCount > 0 ? `${folder.totalCount} 封邮件` : "全部邮件"}。
              这些邮件只存在本机，删除后不可恢复。
            </AlertDialogDescription>
          </AlertDialogHeader>
          {note ? (
            <div className="px-1.5 text-mac-subheadline text-destructive">{note}</div>
          ) : null}
          <AlertDialogFooter>
            <Button variant="secondary" disabled={busy} onClick={onClose}>
              取消
            </Button>
            <Button variant="destructive" disabled={busy} onClick={() => void submit()}>
              {busy ? <Spinner className="size-3.5" /> : null}
              删除文件夹
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    )
  }

  return (
    <Dialog
      open={action !== null}
      onOpenChange={(next) => {
        if (!next && !busy) onClose()
      }}
    >
      <DialogContent
        showCloseButton={false}
        blockOutsideClose={busy}
        onEscapeKeyDown={(event) => {
          if (busy) event.preventDefault()
        }}
        className="w-[min(420px,calc(100vw-48px))]"
      >
        <div className="flex h-12 shrink-0 items-center border-b border-table-line px-4">
          <DialogTitle>重命名文件夹</DialogTitle>
        </div>

        <form
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
          className="px-4 py-4"
        >
          <Input
            ref={inputRef}
            value={name}
            maxLength={60}
            onChange={(event) => setName(event.target.value)}
            className="h-8"
          />
          <p className="mt-2 text-mac-subheadline leading-relaxed text-muted-foreground">
            只改本机的显示名，不影响任何服务器文件夹。
          </p>
        </form>

        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-table-line bg-mac-fill-tertiary px-4 py-3">
          <span className="min-w-0 flex-1 text-mac-subheadline text-destructive">{note ?? ""}</span>
          <div className="flex shrink-0 items-center gap-2">
            <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>
              取消
            </Button>
            <Button
              type="button"
              variant="default"
              disabled={busy || !name.trim()}
              onClick={() => void submit()}
            >
              {busy ? <Spinner className="size-3.5" /> : null}
              保存
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
