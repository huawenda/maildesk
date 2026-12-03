import { useEffect, useRef, useState } from "react"
import { CircleNotch } from "@phosphor-icons/react"
import type { Folder } from "@shared/types"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { describeIpcError, mail } from "@/lib/ipc"

/**
 * 新建 MailDesk 本地文件夹：只存在于本地库，不联网、不同步。
 * 同名文件夹会复用已有的那个（主进程去重）。
 */
export function NewFolderDialog({
  open,
  onClose,
  onCreated
}: {
  open: boolean
  onClose: () => void
  onCreated: (folder: Folder) => void
}) {
  const [name, setName] = useState("")
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) return
    setName("")
    setNote(null)
    setBusy(false)
    // 弹层动画结束后再聚焦，避免焦点被 Dialog 抢回去
    const timer = window.setTimeout(() => inputRef.current?.focus(), 60)
    return () => window.clearTimeout(timer)
  }, [open])

  const submit = async () => {
    const label = name.trim()
    if (!label || busy) return
    setBusy(true)
    setNote(null)
    try {
      const folder = await mail.folders.createLocal(label)
      onCreated(folder)
      onClose()
    } catch (error) {
      setNote("新建失败 · " + describeIpcError(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) onClose()
      }}
    >
      <DialogContent showCloseButton={false} className="w-[min(400px,calc(100vw-48px))]">
        <div className="flex h-12 shrink-0 items-center border-b border-table-line px-4">
          <DialogTitle>新建文件夹</DialogTitle>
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
            placeholder="文件夹名称"
            onChange={(event) => setName(event.target.value)}
            className="h-8"
          />
          {note ? (
            <p className="mt-2 text-[11.5px] text-destructive">{note}</p>
          ) : (
            <p className="mt-2 text-[11.5px] leading-relaxed text-muted-foreground">
              文件夹只在本机保存，不会同步到邮箱服务器。
            </p>
          )}
        </form>
        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-table-line px-4 py-3">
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
            disabled={busy || !name.trim()}
            onClick={() => void submit()}
            className="flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-[12.5px] font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-40"
          >
            {busy ? <CircleNotch className="size-3.5 animate-spin" /> : null}
            新建
          </button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
