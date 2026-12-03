import { useEffect, useState } from "react"
import { CircleNotch, Folder, Tray, PaperPlaneTilt, Archive, MagnifyingGlass, X } from "@phosphor-icons/react"
import type { Folder as FolderRow } from "@shared/types"
import type { NavFolder } from "@/lib/live"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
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
  const [filter, setFilter] = useState("")
  const mode = request?.mode ?? "move"

  useEffect(() => {
    if (!request) return
    setSelected(null)
    setBusy(false)
    setNote(null)
    setFilter("")
  }, [request])

  if (!request) {
    return null
  }

  const disabled = (id: string) => mode === "move" && id === currentFolderId
  const canConfirm = Boolean(selected) && !busy
  const targetIsLocal = Boolean(selected && localFolders.some((folder) => folder.id === selected))
  const keyword = filter.trim().toLowerCase()
  const serverTargets = serverFolders.filter(
    (folder) => folder.selectable && (!keyword || folder.label.toLowerCase().includes(keyword))
  )
  // 自建文件夹的 \Noselect 容器也要显示：只作为分组标题，不能选中。
  // 只在它的子树里有匹配项时保留，避免搜索时留下空容器。
  const serverVisibleIds = new Set(serverTargets.map((folder) => folder.id))
  const folderById = new Map(serverFolders.map((folder) => [folder.id, folder]))
  for (const folder of serverTargets) {
    let parentId = folder.parentId
    while (parentId && !serverVisibleIds.has(parentId)) {
      serverVisibleIds.add(parentId)
      parentId = folderById.get(parentId)?.parentId ?? null
    }
  }
  const serverRows = serverFolders.filter((folder) => serverVisibleIds.has(folder.id))
  const localMatches = localFolders.filter(
    (folder) => !keyword || folder.name.toLowerCase().includes(keyword)
  )
  const noMatches = serverTargets.length === 0 && localMatches.length === 0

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
          "flex h-8 w-full shrink-0 items-center gap-2 rounded-md pr-2 text-left text-[12.5px] transition-colors",
          blocked ? "cursor-default text-muted-foreground/50" : "hover:bg-row-hover",
          active && "bg-row-selected font-medium"
        )}
      >
        <Icon className={cn("size-3.5 shrink-0", active ? "text-primary" : "text-muted-foreground")} />
        <span className="truncate">{label}</span>
        {blocked ? <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">当前</span> : null}
      </button>
    )
  }

  const containerRow = (folder: NavFolder) => (
    <div
      key={folder.id}
      style={{ paddingLeft: 12 + folder.depth * 16 }}
      className="flex h-8 w-full shrink-0 items-center gap-2 rounded-md pr-2 text-[12.5px] text-muted-foreground"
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
          <span className="mt-1 text-[11px] text-muted-foreground">
            共 {request.ids.length} 封 · 选择目标文件夹
          </span>
        </div>

        <div className="shrink-0 px-4 pb-2 pt-2">
          <div className="flex h-8 items-center gap-1.5 rounded-lg border border-border bg-muted px-2">
            <MagnifyingGlass className="size-3.5 shrink-0 text-muted-foreground" />
            <input
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              placeholder="筛选文件夹…"
              aria-label="筛选目标文件夹"
              className="min-w-0 flex-1 bg-transparent text-[12.5px] text-foreground outline-none placeholder:text-muted-foreground"
            />
            {filter ? (
              <button
                type="button"
                aria-label="清空筛选"
                onClick={() => setFilter("")}
                className="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground"
              >
                <X className="size-3" />
              </button>
            ) : null}
          </div>
        </div>

        <div className="flex min-h-0 flex-col gap-0.5 px-2 py-2">
          {noMatches ? (
            <div className="px-3 py-8 text-center text-[12px] text-muted-foreground">没有匹配的文件夹</div>
          ) : null}

          {serverRows.length > 0 ? (
            <section className="flex min-h-0 flex-col">
              <div className="mb-1 flex shrink-0 items-center gap-1.5 px-3 py-1 text-[11px] font-medium text-muted-foreground">
                <Archive className="size-3.5" />
                <span className="truncate">{accountEmail ?? "服务端账户"}</span>
              </div>
              <div className="scrollbar-overlay flex max-h-[32vh] min-h-0 flex-col gap-0.5 overflow-y-auto">
                {serverRows.map((folder) =>
                  folder.selectable
                    ? folderRow(folder.id, folder.label, folder.depth, "folder")
                    : containerRow(folder)
                )}
              </div>
            </section>
          ) : null}

          {localMatches.length > 0 ? (
            <section
              className={cn(
                "flex min-h-0 flex-col",
                serverRows.length > 0 && "mt-2 border-t border-border pt-2"
              )}
            >
              <div className="mb-1 flex shrink-0 items-center gap-1.5 px-3 py-1 text-[11px] font-medium text-muted-foreground">
                <Archive className="size-3.5" />
                <span>MailDesk</span>
              </div>
              <div className="scrollbar-overlay flex max-h-[15vh] min-h-0 flex-col gap-0.5 overflow-y-auto">
                {localMatches.map((folder) =>
                  folderRow(
                    folder.id,
                    folder.name,
                    0,
                    folder.id === "local-inbox" ? "inbox" : folder.id === "local-sent" ? "sent" : "folder"
                  )
                )}
              </div>
            </section>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-table-line px-4 py-3">
          <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">{note ?? ""}</span>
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
              disabled={!canConfirm}
              onClick={() => void submit()}
              className="flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-[12.5px] font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-40"
            >
              {busy ? <CircleNotch className="size-3.5 animate-spin" /> : null}
              {mode === "copy" ? "复制到这里" : targetIsLocal ? "归档到这里" : "移动到这里"}
            </button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
