import { useEffect, useRef, useState } from "react"
import { CircleNotch } from "@phosphor-icons/react"
import type { Folder } from "@shared/types"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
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

  const deleting = action?.mode === "delete"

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
          <DialogTitle>{deleting ? "删除文件夹" : "重命名文件夹"}</DialogTitle>
        </div>

        {deleting ? (
          <div className="px-4 py-4">
            <DialogDescription className="text-[12.5px] leading-relaxed">
              将删除「{action?.folder.name ?? ""}」以及其中的{" "}
              {action && action.folder.totalCount > 0 ? `${action.folder.totalCount} 封邮件` : "全部邮件"}。
              这些邮件只存在本机，删除后不可恢复。
            </DialogDescription>
          </div>
        ) : (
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
            <p className="mt-2 text-[11.5px] leading-relaxed text-muted-foreground">
              只改本机的显示名，不影响任何服务器文件夹。
            </p>
          </form>
        )}

        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-table-line px-4 py-3">
          <span className="min-w-0 flex-1 text-[11.5px] text-destructive">{note ?? ""}</span>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={onClose}
              className="h-8 rounded-lg px-3 text-[12.5px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
            >
              取消
            </button>
            <button
              type="button"
              disabled={busy || (!deleting && !name.trim())}
              onClick={() => void submit()}
              className={
                deleting
                  ? "flex h-8 items-center gap-1.5 rounded-lg bg-destructive px-3.5 text-[12.5px] font-medium text-destructive-foreground transition-opacity hover:opacity-90 disabled:opacity-40"
                  : "flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-[12.5px] font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-40"
              }
            >
              {busy ? <CircleNotch className="size-3.5 animate-spin" /> : null}
              {deleting ? "删除" : "保存"}
            </button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
