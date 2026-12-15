import { useEffect, useMemo, useRef, useState } from "react"
import { Archive, Folder, HardDrives, PaperPlaneTilt, Trash, Tray } from "@phosphor-icons/react"
import type { Folder as FolderRow, FolderEmptyProgress, FolderUsage } from "@shared/types"
import { Button } from "@/components/ui/button"
import { Progress } from "@/components/ui/progress"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Spinner } from "@/components/ui/spinner"
import { Tip } from "@/components/ui/tooltip"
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

/** MailDesk 本地账户的固定 id（迁移 v13 建） */
const LOCAL_ACCOUNT_ID = "maildesk-local"

type ManageRow =
  | { kind: "group"; key: string; label: string; icon?: "folder" | "archive" | "drive" }
  | { kind: "divider"; key: string }
  | { kind: "folder"; key: string; folder: FolderRow; label: string; depth: number }

interface MailboxManageDialogProps {
  open: boolean
  accountId: string | null
  accountEmail?: string | null
  /** 该账户的全部文件夹（含未启用），用来给统计行配名字与层级 */
  folders: FolderRow[]
  /** MailDesk 本地账户的文件夹：单独成组统计，占用同样能清空 */
  localFolders: FolderRow[]
  onClose: () => void
  /** 永久删除该文件夹的全部邮件（服务器 + 本地），失败返回 null */
  onEmptyFolder: (folderId: string, label: string) => Promise<{ deleted: number; failed: number } | null>
  /** 永久删除本地文件夹里的全部邮件（只动本地库），失败返回 null */
  onEmptyLocalFolder: (folderId: string, label: string) => Promise<{ deleted: number; failed: number } | null>
}

/**
 * 邮箱管理：按文件夹列出本地邮件数与占用（邮件本体 + 附件），并支持一键清空某个文件夹。
 * 本体只统计正文列（有 HTML 取 HTML、否则纯文本），正文未缓存时按「整封 − 附件」估算；
 * 附件按服务器声明的解码尺寸叠加，与本地是否已缓存无关。
 * 列表分两个账户组（服务端账户 / MailDesk），与「移动到文件夹」同口径（2026-12-07 用户要求）。
 */
export function MailboxManageDialog({
  open,
  accountId,
  accountEmail,
  folders,
  localFolders,
  onClose,
  onEmptyFolder,
  onEmptyLocalFolder
}: MailboxManageDialogProps) {
  const [usage, setUsage] = useState<FolderUsage[]>([])
  const [loading, setLoading] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [pending, setPending] = useState<{
    folder: FolderRow
    label: string
    count: number
    bytes: number
    local: boolean
  } | null>(null)
  const [busy, setBusy] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [progress, setProgress] = useState<FolderEmptyProgress | null>(null)

  const load = (id: string) => {
    setLoading(true)
    setNote(null)
    // 服务端账户与 MailDesk 本地账户一起统计：本地组也要显示数量与占用
    return Promise.all([mail.folders.usage(id), mail.folders.usage(LOCAL_ACCOUNT_ID)])
      .then(([server, local]) => setUsage([...server, ...local]))
      .catch((error) => setNote(ipcErrorMessage(error)))
      .finally(() => setLoading(false))
  }

  useEffect(() => {
    if (!open || !accountId) return
    setPending(null)
    setUsage([])
    setProgress(null)
    setStopping(false)
    void load(accountId)
  }, [open, accountId])

  useEffect(() => {
    if (!open || !accountId) return
    return mail.folders.onEmptyProgress((next) => {
      if (pending?.folder.id === next.folderId) setProgress(next)
    })
  }, [open, accountId, pending?.folder.id])

  const usageOf = useMemo(() => new Map(usage.map((item) => [item.folderId, item])), [usage])

  /**
   * 统计行：两个账户组（服务端账户 / MailDesk）。服务端组里系统文件夹平铺、自建文件夹收进
   * 「其他文件夹」分组标题下；MailDesk 组的本地文件夹直接平铺，占用同样可以清空。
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
      // 与侧栏 / 移动文件夹弹窗同一口径：先按拖拽排序写入的 sortOrder，再回落到路径
      .sort((a, b) => a.sortOrder - b.sortOrder || a.path.localeCompare(b.path, "zh-Hans-CN"))

    const serverRows: ManageRow[] = [
      { kind: "group", key: "account", label: accountEmail ?? "服务端账户", icon: "drive" },
      ...system
    ]

    if (custom.length > 0) {
      const container = custom.find((folder) => segmentsOf(folder).length === 1 && children(folder).length > 0)
      serverRows.push({
        kind: "group",
        key: container?.id ?? "custom-group",
        label: container ? displayName(container) : "其他文件夹"
      })
      serverRows.push(
        ...custom
          .filter((folder) => folder.id !== container?.id)
          .map((folder) => ({
            kind: "folder" as const,
            folder,
            label: displayName(folder),
            depth: Math.max(1, segmentsOf(folder).length - 1),
            key: folder.id
          }))
      )
    }

    return [
      ...serverRows,
      { kind: "divider", key: "local-divider" },
      { kind: "group", key: "local-account", label: "MailDesk", icon: "archive" },
      ...localFolders.map((folder) => ({
        kind: "folder" as const,
        folder,
        label: folder.name,
        depth: 0,
        key: folder.id
      }))
    ]
  }, [folders, usageOf, localFolders, accountEmail])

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
    setStopping(false)
    setProgress(null)
    try {
      // 本地文件夹只动本地库；服务端文件夹走「服务器 + 本地」永久删除
      const result = pending.local
        ? await onEmptyLocalFolder(pending.folder.id, pending.label)
        : await onEmptyFolder(pending.folder.id, pending.label)
      if (result) {
        setPending(null)
        if (accountId) await load(accountId)
      }
    } finally {
      setBusy(false)
      setStopping(false)
    }
  }

  const stopNow = async () => {
    if (!pending || stopping) return
    setStopping(true)
    try {
      await mail.folders.stopEmpty(pending.folder.id)
      setNote("将在当前批次结束后停止…")
    } catch {
      setStopping(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // 运行中允许关闭：删除在引擎里继续，关闭只收起对话框（2026-12-14）
        if (!next) onClose()
      }}
    >
      <DialogContent
        className="w-[min(600px,calc(100vw-48px))]"
        showCloseButton
        blockOutsideClose={Boolean(pending) && !busy}
        onEscapeKeyDown={(event) => {
          if (pending && !busy) event.preventDefault()
        }}
      >
        <div className="flex h-12 shrink-0 flex-col justify-center border-b border-table-line px-4 pr-10">
          <DialogTitle>邮箱管理</DialogTitle>
          <span className="mt-1 truncate text-mac-caption text-mac-label-secondary">{accountEmail ?? ""}</span>
        </div>

        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-table-line bg-mac-fill-quinary px-4 py-2 text-mac-caption text-mac-label-secondary">
          <span className="truncate">
            共 {folderCount} 个文件夹 · {totalCount} 封邮件
          </span>
          <span className="shrink-0 tabular-nums">总占用 {formatSize(totalBytes)}</span>
        </div>

        {/* 与「移动到文件夹」同一套列表规则：最小 220px / 最大 55vh，溢出时内部滚动（2026-12-07 用户要求） */}
        <div className="flex flex-col">
          <div className="grid shrink-0 grid-cols-[minmax(0,1fr)_72px_88px_36px] items-center gap-2 border-b border-table-line py-1.5 pl-[34px] pr-4 text-mac-caption font-medium text-mac-label-secondary">
            <span>文件夹</span>
            <span className="text-right">数量</span>
            <span className="text-right">占用</span>
            <span />
          </div>

          <ScrollArea
            className="max-h-[55vh] min-h-[220px]"
            viewportClassName="flex flex-col gap-0.5 px-2 py-2"
          >
            {loading && rows.length === 0 ? (
              <div className="flex h-[220px] shrink-0 items-center justify-center gap-2 text-mac-body text-mac-label-secondary">
                <Spinner className="size-4" /> 正在统计…
              </div>
            ) : rows.length === 0 ? (
              <div className="flex h-[220px] shrink-0 items-center justify-center text-mac-body text-mac-label-secondary">
                没有可统计的文件夹
              </div>
            ) : (
              rows.map((row) => {
                if (row.kind === "divider") {
                  // 与「移动到文件夹」同款：账户组之间一条内缩的 --border 分隔线
                  return <div key={row.key} className="mx-2 my-2 h-px shrink-0 bg-border" aria-hidden />
                }
                if (row.kind === "group") {
                  const GroupIcon = row.icon === "drive" ? HardDrives : row.icon === "archive" ? Archive : Folder
                  // 账户组标题用 11px 小标题；「其他文件夹」是文件夹级分组，字号与文件夹行一致（2026-12-07 用户要求）
                  const accountHeader = row.icon === "drive" || row.icon === "archive"
                  return (
                    <div
                      key={row.key}
                      className={cn(
                        // gap-2 与文件夹行一致：图标都在 12px，文字都在 34px（和列头「文件夹」同一条竖线）
                        "mb-1 flex shrink-0 items-center gap-2 px-3 py-1 font-medium text-muted-foreground",
                        accountHeader ? "text-mac-subheadline" : "text-mac-body"
                      )}
                    >
                      <GroupIcon className="size-3.5" />
                      <span className="truncate">{row.label}</span>
                    </div>
                  )
                }
                const { folder } = row
                const stat = usageOf.get(folder.id)
                const count = stat?.count ?? 0
                const bytes = stat?.bytes ?? 0
                const depth = Math.min(3, row.depth)
                const isLocal = localFolders.some((item) => item.id === folder.id)
                const RowIcon =
                  folder.id === "local-inbox" ? Tray : folder.id === "local-sent" ? PaperPlaneTilt : Folder
                return (
                  <div
                    key={row.key}
                    className="group grid h-8 shrink-0 grid-cols-[minmax(0,1fr)_72px_88px_36px] items-center gap-2 rounded-mac-item pr-2 text-mac-body transition-colors hover:bg-row-hover"
                    // 与「移动到文件夹」同口径：12px 起步（和组标题图标对齐），每级缩进 16px
                    style={{ paddingLeft: 12 + depth * 16 }}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <RowIcon
                        className={cn(
                          "size-3.5 shrink-0",
                          folder.role === "inbox" || folder.id === "local-inbox"
                            ? "text-mac-accent"
                            : "text-mac-label-secondary"
                        )}
                      />
                      <span className="truncate" title={folder.path}>
                        {row.label}
                      </span>
                      {!folder.enabled && !isLocal ? (
                        <span className="shrink-0 rounded bg-mac-fill-tertiary px-1 py-px text-mac-caption text-mac-label-secondary">
                          未同步
                        </span>
                      ) : null}
                    </span>
                    <span className="text-right text-mac-subheadline tabular-nums text-muted-foreground">
                      {count > 0 ? count : "-"}
                    </span>
                    <span className="text-right text-mac-subheadline tabular-nums text-muted-foreground">
                      {bytes > 0 ? formatSize(bytes) : "-"}
                    </span>
                    <Tip label={`删除「${row.label}」的全部邮件`}>
                      <button
                        type="button"
                        aria-label={`删除「${row.label}」的全部邮件`}
                        disabled={count === 0}
                        onClick={() => {
                          setProgress(null)
                          setPending({ folder, label: row.label, count, bytes, local: isLocal })
                        }}
                        className="flex size-6 items-center justify-center justify-self-end rounded text-muted-foreground/70 transition-colors hover:bg-destructive/10 hover:text-destructive disabled:pointer-events-none disabled:opacity-30"
                      >
                        <Trash className="size-3.5" />
                      </button>
                    </Tip>
                  </div>
                )
              })
            )}
          </ScrollArea>
        </div>

        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-table-line bg-mac-fill-tertiary px-4 py-3">
          <span className="min-w-0 flex-1 text-mac-subheadline leading-relaxed text-muted-foreground">
            {note ?? ""}
          </span>
          <Button type="button" variant="secondary" onClick={onClose}>
            关闭
          </Button>
        </div>

        {pending ? (
          <div ref={confirmRef} role="alertdialog" aria-modal="true" aria-label="永久删除全部邮件" className="absolute inset-0 z-10 flex flex-col bg-popover">
            <div className="flex h-12 shrink-0 items-center border-b border-table-line px-4">
              <DialogTitle>永久删除全部邮件</DialogTitle>
            </div>
            <div className="flex-1 px-4 py-4">
              {busy ? (
                <div className="flex flex-col gap-2" aria-live="polite">
                  <div className="text-mac-callout font-medium text-mac-label">
                    {progress
                      ? `${progress.phase === "server" ? "正在删除服务器副本" : "正在清理本地"} ${progress.done} / ${progress.total}`
                      : "正在删除…"}
                  </div>
                  <Progress
                    value={
                      progress && progress.total > 0
                        ? Math.round((progress.done / progress.total) * 100)
                        : 0
                    }
                    aria-label="删除进度"
                    className="[&_[data-slot=progress-track]]:h-1 [&_[data-slot=progress-track]]:bg-primary/15 [&_[data-slot=progress-track]]:shadow-none [&_[data-slot=progress-indicator]]:bg-primary"
                  />
                  {progress ? (
                    <div className="tabular-nums text-mac-caption text-mac-label-secondary">
                      已删除 {progress.deleted} · 失败 {progress.failed}
                    </div>
                  ) : null}
                  <div className="text-mac-caption leading-relaxed text-mac-label-secondary">
                    可关闭窗口，后台继续。
                  </div>
                </div>
              ) : (
                <DialogDescription className="text-mac-callout leading-relaxed">
                  将永久删除「{pending.label}」中的 {pending.count} 封邮件（
                  {pending.local ? "仅本地" : "服务器与本地"}，约 {formatSize(pending.bytes)}），此操作不可恢复。
                </DialogDescription>
              )}
            </div>
            <div className="flex shrink-0 items-center justify-end gap-2 border-t border-table-line bg-mac-fill-tertiary px-4 py-3">
              {busy ? (
                <Button type="button" variant="secondary" disabled={stopping} onClick={() => void stopNow()}>
                  {stopping ? "正在停止…" : "停止删除"}
                </Button>
              ) : (
                <Button type="button" variant="secondary" onClick={() => setPending(null)}>
                  取消
                </Button>
              )}
              <Button
                type="button"
                variant="destructive"
                disabled={busy}
                onClick={() => void confirmDelete()}
              >
                {busy ? <Spinner className="size-3.5" /> : null}
                永久删除 {pending.count} 封
              </Button>
            </div>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
