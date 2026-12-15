import { useEffect, useState } from "react"
import { Folder, Tray, PaperPlaneTilt, Archive, HardDrives } from "@phosphor-icons/react"
import type { Folder as FolderRow } from "@shared/types"
import type { NavFolder } from "@/lib/live"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Spinner } from "@/components/ui/spinner"
import { cn } from "@/lib/utils"

/**
 * 移动到 / 复制到：先选操作，再在弹窗里选目标文件夹。
 * 同时列出当前服务端账户的文件夹与 MailDesk 本地文件夹；确定后由调用方执行 move / copy。
 */
export function TransferDialog({
  request,
  accountEmail,
  serverFolders,
  localFolders,
  currentFolderId,
  onClose,
  onConfirm
}: {
  request: { mode: "move" | "copy"; ids: string[] } | null
  accountEmail?: string | null
  /** 侧栏导航项：带层级与可选状态 */
  serverFolders: NavFolder[]
  localFolders: FolderRow[]
  currentFolderId: string
  onClose: () => void
  onConfirm: (targetFolderId: string) => Promise<boolean>
}) {
  const [selected, setSelected] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const mode = request?.mode ?? "move"

  useEffect(() => {
    if (!request) return
    setSelected(null)
    setBusy(false)
    setNote(null)
  }, [request])

  if (!request) {
    return null
  }

  const disabled = (id: string) => mode === "move" && id === currentFolderId
  const canConfirm = Boolean(selected) && !busy
  const targetIsLocal = Boolean(selected && localFolders.some((folder) => folder.id === selected))
  const serverSelectable = serverFolders.filter((folder) => folder.selectable)
  // 自建文件夹的 \Noselect 容器只作为分组标题显示，不能选中；
  // 只在它的子树里有可选文件夹时保留，避免留下空容器。
  const serverVisibleIds = new Set(serverSelectable.map((folder) => folder.id))
  const folderById = new Map(serverFolders.map((folder) => [folder.id, folder]))
  for (const folder of serverSelectable) {
    let parentId = folder.parentId
    while (parentId && !serverVisibleIds.has(parentId)) {
      serverVisibleIds.add(parentId)
      parentId = folderById.get(parentId)?.parentId ?? null
    }
  }
  const serverRows = serverFolders.filter((folder) => serverVisibleIds.has(folder.id))
  const noFolders = serverSelectable.length === 0 && localFolders.length === 0

  const submit = async () => {
    if (!selected || busy) return
    setBusy(true)
    setNote(null)
    const ok = await onConfirm(selected)
    setBusy(false)
    if (!ok) setNote("操作失败，请稍后重试")
  }

  const folderRow = (id: string, label: string, depth: number, icon: "folder" | "inbox" | "sent") => {
    const Icon = icon === "inbox" ? Tray : icon === "sent" ? PaperPlaneTilt : Folder
    const active = selected === id
    const blocked = disabled(id)
    return (
      <button
        key={id}
        type="button"
        disabled={blocked}
        onClick={() => setSelected(id)}
        style={{ paddingLeft: 12 + depth * 16 }}
        className={cn(
          "flex h-8 w-full shrink-0 items-center gap-2 rounded-md pr-2 text-left text-mac-callout transition-colors",
          blocked
            ? "cursor-default text-muted-foreground/50"
            : active
              ? "bg-row-selected font-medium"
              : "hover:bg-row-hover"
        )}
      >
        <Icon className={cn("size-3.5 shrink-0", active ? "text-primary" : "text-muted-foreground")} />
        <span className="truncate">{label}</span>
        {blocked ? <span className="ml-auto shrink-0 text-mac-subheadline text-muted-foreground">当前</span> : null}
      </button>
    )
  }

  const containerRow = (folder: NavFolder) => (
    <div
      key={folder.id}
      style={{ paddingLeft: 12 + folder.depth * 16 }}
      className="flex h-8 w-full shrink-0 items-center gap-2 rounded-md pr-2 text-mac-callout text-muted-foreground"
    >
      <Folder className="size-3.5 shrink-0" />
      <span className="truncate">{folder.label}</span>
    </div>
  )

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !busy) onClose()
      }}
    >
      <DialogContent showCloseButton className="w-[min(420px,calc(100vw-48px))]">
        <div className="flex h-12 shrink-0 flex-col justify-center border-b border-table-line px-4 pr-10">
          <DialogTitle>{mode === "move" ? "移动邮件" : "复制邮件"}</DialogTitle>
          <span className="mt-1 text-mac-subheadline text-muted-foreground">
            共 {request.ids.length} 封 · 选择目标文件夹
          </span>
        </div>

        <ScrollArea
          className="max-h-[55vh] min-h-[220px]"
          viewportClassName="flex flex-col gap-0.5 px-2 py-2"
        >
          {noFolders ? (
            <Empty className="gap-2 p-0 px-3 py-8 text-mac-callout text-muted-foreground">
              <EmptyHeader>
                <EmptyTitle className="text-mac-callout font-normal text-muted-foreground">
                  没有可选的文件夹
                </EmptyTitle>
              </EmptyHeader>
            </Empty>
          ) : null}
          {serverRows.length > 0 ? (
            <div className="mb-1 flex shrink-0 items-center gap-1.5 px-3 py-1 text-mac-subheadline font-medium text-muted-foreground">
              <HardDrives className="size-3.5" />
              <span className="truncate">{accountEmail ?? "服务端账户"}</span>
            </div>
          ) : null}
          {serverRows.map((folder) =>
            folder.selectable
              ? folderRow(folder.id, folder.label, folder.depth, "folder")
              : containerRow(folder)
          )}

          {serverRows.length > 0 && localFolders.length > 0 ? (
            <div className="mx-2 my-2 h-px shrink-0 bg-border" aria-hidden />
          ) : null}
          {localFolders.length > 0 ? (
            <div className="mb-1 flex shrink-0 items-center gap-1.5 px-3 py-1 text-mac-subheadline font-medium text-muted-foreground">
              <Archive className="size-3.5" />
              <span>MailDesk</span>
            </div>
          ) : null}
          {localFolders.map((folder) =>
            folderRow(
              folder.id,
              folder.name,
              0,
              folder.id === "local-inbox" ? "inbox" : folder.id === "local-sent" ? "sent" : "folder"
            )
          )}
        </ScrollArea>

        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-table-line bg-mac-fill-tertiary px-4 py-3">
          <span className="min-w-0 flex-1 truncate text-mac-subheadline text-muted-foreground">{note ?? ""}</span>
          <div className="flex shrink-0 items-center gap-2">
            <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>
              取消
            </Button>
            <Button type="button" disabled={!canConfirm} onClick={() => void submit()}>
              {busy ? <Spinner className="size-3.5" /> : null}
              {mode === "copy" ? "复制到这里" : targetIsLocal ? "归档到这里" : "移动到这里"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
