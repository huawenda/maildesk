import { useEffect, useMemo, useRef, useState } from "react"
import { CircleNotch, Folder, Trash } from "@phosphor-icons/react"
import type { Folder as FolderRow, FolderUsage } from "@shared/types"
import { OverlayScrollbar } from "@/components/OverlayScrollbar"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { useFocusTrap } from "@/hooks/use-focus-trap"
import { formatSize } from "@/lib/format"
import { ipcErrorMessage, mail } from "@/lib/ipc"
import { cn } from "@/lib/utils"

const ROLE_LABEL: Record<string, string> = {
  inbox: "收件箱",
  drafts: "草稿箱",
  sent: "已发送",
  archive: "归档",
  junk: "垃圾邮件",
  trash: "已删除"
}

const displayName = (folder: FolderRow): string =>
  (folder.role && ROLE_LABEL[folder.role]) || folder.name || folder.path

type ManageRow =
  | { kind: "group"; key: string; label: string }
  | { kind: "folder"; key: string; folder: FolderRow; label: string; depth: number }

interface MailboxManageDialogProps {
  open: boolean
  accountId: string | null
  accountEmail?: string | null
  /** 该账户的全部文件夹（含未启用），用来给统计行配名字与层级 */
  folders: FolderRow[]
  onClose: () => void
  /** 永久删除该文件夹的全部邮件（服务器 + 本地），失败返回 null */
  onEmptyFolder: (folderId: string, label: string) => Promise<{ deleted: number; failed: number } | null>
}

/**
 * 邮箱管理：按文件夹列出本地邮件数与体积（邮件本体 + 附件），并支持一键清空某个文件夹。
 * 本体只统计正文列（有 HTML 取 HTML、否则纯文本），正文未缓存时按「整封 − 附件」估算；
 * 附件按服务器声明的解码尺寸叠加，与本地是否已缓存无关。
 */
export function MailboxManageDialog({
  open,
  accountId,
  accountEmail,
  folders,
  onClose,
  onEmptyFolder
}: MailboxManageDialogProps) {
  const [usage, setUsage] = useState<FolderUsage[]>([])
  const [loading, setLoading] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [pending, setPending] = useState<{ folder: FolderRow; label: string; count: number; bytes: number } | null>(null)
  const [busy, setBusy] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)

  const load = (id: string) => {
    setLoading(true)
    setNote(null)
    return mail.folders
      .usage(id)
      .then((rows) => setUsage(rows))
      .catch((error) => setNote(ipcErrorMessage(error)))
      .finally(() => setLoading(false))
  }

  useEffect(() => {
    if (!open || !accountId) return
    setPending(null)
    setUsage([])
    void load(accountId)
  }, [open, accountId])

  const usageOf = useMemo(() => new Map(usage.map((item) => [item.folderId, item])), [usage])

  /**
   * 统计行：系统文件夹平铺，自建文件夹统一收进「其他文件夹」分组标题下（分组行不可选中、
   * 不显示统计与删除按钮）。没有 \\Noselect 容器时用虚拟分组，和侧栏的层级口径一致。
   */
  const rows = useMemo<ManageRow[]>(() => {
    // 未启用的文件夹只有真的存了邮件才露出来：公司邮箱动辄上百个空目录，全列出来没法看
    const visible = folders.filter((folder) => folder.enabled || (usageOf.get(folder.id)?.count ?? 0) > 0)
    const delimiterOf = (folder: FolderRow) => folder.delimiter || "/"
    const children = (folder: FolderRow) =>
      visible.filter((other) => other.id !== folder.id && other.path.startsWith(folder.path + delimiterOf(folder)))
    const segmentsOf = (folder: FolderRow) => folder.path.split(delimiterOf(folder)).filter(Boolean)

    const system: ManageRow[] = visible
      .filter((folder) => folder.role !== null)
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((folder) => ({ kind: "folder", folder, label: displayName(folder), depth: 0, key: folder.id }))

    const custom = visible
      .filter((folder) => folder.role === null)
      .sort((a, b) => a.path.localeCompare(b.path, "zh-Hans-CN"))
    if (custom.length === 0) return system

    const container = custom.find((folder) => segmentsOf(folder).length === 1 && children(folder).length > 0)
    const group: ManageRow = {
      kind: "group",
      key: container?.id ?? "custom-group",
      label: container ? displayName(container) : "其他文件夹"
    }

    const rest: ManageRow[] = custom
      .filter((folder) => folder.id !== container?.id)
      .map((folder) => ({
        kind: "folder" as const,
        folder,
        label: displayName(folder),
        depth: Math.max(1, segmentsOf(folder).length - 1),
        key: folder.id
      }))

    return [...system, group, ...rest]
  }, [folders, usageOf])

  const folderCount = rows.filter((row) => row.kind === "folder").length

  const totalCount = usage.reduce((sum, item) => sum + item.count, 0)
  const totalBytes = usage.reduce((sum, item) => sum + item.bytes, 0)
  const confirmRef = useRef<HTMLDivElement>(null)
  useFocusTrap(confirmRef, Boolean(pending), () => {
    if (!busy) setPending(null)
  })

  const confirmDelete = async () => {
    if (!pending) return
    setBusy(true)
    try {
      const result = await onEmptyFolder(pending.folder.id, pending.label)
      if (result) {
        setPending(null)
        if (accountId) await load(accountId)
      }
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
      <DialogContent
        className="w-[min(600px,calc(100vw-48px))]"
        showCloseButton
        blockOutsideClose={busy || Boolean(pending)}
        onEscapeKeyDown={(event) => {
          if (busy || pending) event.preventDefault()
        }}
      >
        <div className="flex h-12 shrink-0 flex-col justify-center border-b border-table-line px-4 pr-10">
          <DialogTitle>邮箱管理</DialogTitle>
          <span className="mt-1 truncate text-[11px] text-muted-foreground">{accountEmail ?? ""}</span>
        </div>

        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-table-line bg-foreground/[0.02] px-4 py-2 text-[11.5px] text-muted-foreground">
          <span className="truncate">
            共 {folderCount} 个文件夹 · {totalCount} 封邮件
          </span>
          <span className="shrink-0 tabular-nums">总体积 {formatSize(totalBytes)}</span>
        </div>

        <div className="relative flex min-h-0 flex-1 flex-col">
          <div className="grid shrink-0 grid-cols-[minmax(0,1fr)_72px_88px_36px] items-center gap-2 border-b border-table-line py-1.5 pl-[30px] pr-2 text-[11px] font-medium text-muted-foreground">
            <span>文件夹</span>
            <span className="text-right">邮件</span>
            <span className="text-right">体积</span>
            <span />
          </div>

          <div
            ref={listRef}
            className="scrollbar-overlay flex min-h-[220px] max-h-[52vh] flex-1 flex-col gap-0.5 overflow-y-auto px-2 py-1"
          >
            {loading && rows.length === 0 ? (
              <div className="flex h-[220px] items-center justify-center gap-2 text-[12.5px] text-muted-foreground">
                <CircleNotch className="size-4 animate-spin" /> 正在统计…
              </div>
            ) : rows.length === 0 ? (
              <div className="flex h-[220px] items-center justify-center text-[12.5px] text-muted-foreground">
                没有可统计的文件夹
              </div>
            ) : (
              rows.map((row) => {
                if (row.kind === "group") {
                  return (
                    <div
                      key={row.key}
                      className="flex h-7 items-center gap-2 px-2 text-[12px] font-medium text-foreground"
                    >
                      <Folder className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="truncate">{row.label}</span>
                    </div>
                  )
                }
                const { folder } = row
                const stat = usageOf.get(folder.id)
                const count = stat?.count ?? 0
                const bytes = stat?.bytes ?? 0
                const depth = Math.min(3, row.depth)
                return (
                  <div
                    key={row.key}
                    className="group grid h-8 grid-cols-[minmax(0,1fr)_72px_88px_36px] items-center gap-2 rounded-md pr-2 text-[12.5px] transition-colors hover:bg-row-hover"
                    style={{ paddingLeft: 8 + depth * 14 }}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <Folder
                        className={cn(
                          "size-3.5 shrink-0",
                          folder.role === "inbox" ? "text-primary" : "text-muted-foreground"
                        )}
                      />
                      <span className="truncate" title={folder.path}>
                        {row.label}
                      </span>
                      {!folder.enabled ? (
                        <span className="shrink-0 rounded bg-muted px-1 py-px text-[10px] text-muted-foreground">
                          未同步
                        </span>
                      ) : null}
                    </span>
                    <span className="text-right text-[11.5px] tabular-nums text-muted-foreground">
                      {count > 0 ? count : "-"}
                    </span>
                    <span className="text-right text-[11.5px] tabular-nums text-muted-foreground">
                      {bytes > 0 ? formatSize(bytes) : "-"}
                    </span>
                    <button
                      type="button"
                      title={`删除「${row.label}」的全部邮件`}
                      aria-label={`删除「${row.label}」的全部邮件`}
                      disabled={count === 0}
                      onClick={() => setPending({ folder, label: row.label, count, bytes })}
                      className="flex size-6 items-center justify-center justify-self-end rounded text-muted-foreground/70 transition-colors hover:bg-destructive/10 hover:text-destructive disabled:pointer-events-none disabled:opacity-30"
                    >
                      <Trash className="size-3.5" />
                    </button>
                  </div>
                )
              })
            )}
          </div>
          <OverlayScrollbar target={listRef} />
        </div>

        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-table-line px-4 py-3">
          <span className="min-w-0 flex-1 text-[11px] leading-relaxed text-muted-foreground">
            {note ?? "体积 = 邮件本体 + 附件大小（附件按服务器声明的解码尺寸计）。"}
          </span>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="h-8 shrink-0 rounded-lg border border-border px-3 text-[12.5px] text-foreground transition-colors hover:bg-accent disabled:opacity-40"
          >
            关闭
          </button>
        </div>

        {pending ? (
          <div ref={confirmRef} role="alertdialog" aria-modal="true" aria-label="永久删除全部邮件" className="absolute inset-0 z-10 flex flex-col bg-popover">
            <div className="flex h-12 shrink-0 items-center border-b border-table-line px-4">
              <DialogTitle>永久删除全部邮件</DialogTitle>
            </div>
            <div className="flex-1 px-4 py-4">
              <DialogDescription className="text-[12.5px] leading-relaxed">
                将永久删除「{pending.label}」中的 {pending.count} 封邮件（服务器与本地，
                约 {formatSize(pending.bytes)}），此操作不可恢复。
              </DialogDescription>
            </div>
            <div className="flex shrink-0 items-center justify-end gap-2 border-t border-table-line px-4 py-3">
              <button
                type="button"
                disabled={busy}
                onClick={() => setPending(null)}
                className="h-8 rounded-lg px-3 text-[12.5px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
              >
                取消
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void confirmDelete()}
                className="flex h-8 items-center gap-1.5 rounded-lg bg-destructive px-3.5 text-[12.5px] font-medium text-destructive-foreground transition-opacity hover:opacity-90 disabled:opacity-40"
              >
                {busy ? <CircleNotch className="size-3.5 animate-spin" /> : null}
                永久删除 {pending.count} 封
              </button>
            </div>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
