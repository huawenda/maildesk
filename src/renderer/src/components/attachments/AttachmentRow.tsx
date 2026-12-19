import type { CSSProperties, ReactNode } from "react"
import {
  ArrowSquareOut,
  Clock,
  CloudArrowDown,
  DownloadSimple,
  FileArchive,
  FileImage,
  FileText,
  FileXls,
  FolderOpen,
  Trash,
  X
} from "@phosphor-icons/react"
import type { AttachmentListItem } from "@shared/types"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from "@/components/ui/context-menu"
import { Spinner } from "@/components/ui/spinner"
import { Tip } from "@/components/ui/tooltip"
import type { AttachmentProgressView } from "@/hooks/use-attachments"
import { ROW_LAYOUT, type AttachmentCols } from "@/lib/attachment-columns"
import type { AttachmentRowStatus } from "@/lib/attachment-status"
import { formatSize } from "@/lib/format"
import { mail } from "@/lib/ipc"
import { attachmentKind } from "@/lib/live"
import { cn } from "@/lib/utils"

const attachmentIcons = {
  image: FileImage,
  pdf: FileText,
  doc: FileText,
  sheet: FileXls,
  zip: FileArchive,
  other: FileText
} as const

/** 系统文件夹用中文角色名，与侧栏一致；自建文件夹保留服务器名。 */
const ROLE_LABEL: Record<string, string> = {
  inbox: "收件箱",
  sent: "已发送",
  drafts: "草稿",
  junk: "垃圾邮件",
  trash: "已删除",
  archive: "归档"
}

function formatStamp(ms: number | null): string {
  if (!ms) return "—"
  const date = new Date(ms)
  const pad = (value: number) => String(value).padStart(2, "0")
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function AttachmentRow({
  item,
  cols,
  status,
  progress,
  selected = false,
  selectionCount = 0,
  batchRunning = false,
  canBatchDownload = false,
  canBatchSave = false,
  canBatchRemove = false,
  first = false,
  last = false,
  onSelect,
  onBatchDownload,
  onBatchSave,
  onBatchRemove,
  onClearSelection,
  onDownload,
  onCancel,
  onOpen,
  onLocate,
  onRemove,
  onOpenMessage,
  style
}: {
  item: AttachmentListItem
  /** 表头当前列宽（行与表头共用同一套取值） */
  cols: AttachmentCols
  status: AttachmentRowStatus
  progress?: AttachmentProgressView
  selected?: boolean
  /** 当前多选集合里的行数（选中行右键出批量菜单） */
  selectionCount?: number
  batchRunning?: boolean
  canBatchDownload?: boolean
  canBatchSave?: boolean
  canBatchRemove?: boolean
  /** 第一行 / 最后一行：高亮条与表头、底栏的间距补成和行间距一致（行间是 2+2=4px） */
  first?: boolean
  last?: boolean
  /** additive = Ctrl/⌘ 点击，range = Shift 点击 */
  onSelect: (additive: boolean, range: boolean) => void
  onBatchDownload: () => void
  onBatchSave: () => void
  onBatchRemove: () => void
  onClearSelection: () => void
  onDownload: (item: AttachmentListItem) => void
  onCancel: (item: AttachmentListItem) => void
  onOpen: (item: AttachmentListItem) => void
  onLocate: (item: AttachmentListItem, action: "reveal" | "copy") => void
  onRemove: (item: AttachmentListItem) => void
  onOpenMessage: (id: string) => void
  style: CSSProperties
}) {
  const Icon = attachmentIcons[attachmentKind(item.filename, item.mime)]
  // MailDesk 本地文件夹带前缀：与服务器文件夹同名（例如两个「已删除」）时能区分开
  const folderText = item.folderLocal
    ? `MailDesk · ${item.folderName}`
    : (ROLE_LABEL[item.folderRole ?? ""] ?? item.folderName)
  const percent =
    progress && progress.total && progress.total > 0
      ? Math.min(99, Math.round((progress.loaded / progress.total) * 100))
      : null
  const downloaded = status === "downloaded"
  const refreshing = status === "prefetching" || status === "downloading"
  const failed = status === "error"

  const row = (
    <div
      tabIndex={0}
      aria-label={`${item.filename ?? "附件"}，回车打开所属邮件`}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return
        if (event.key === "Enter") {
          event.preventDefault()
          onOpenMessage(item.messageId)
        } else if (event.key === " ") {
          event.preventDefault()
          onSelect(false, false)
        }
      }}
      onClick={(event) => onSelect(event.ctrlKey || event.metaKey, event.shiftKey)}
      className={cn(
        ROW_LAYOUT,
        "group relative isolate h-8 cursor-default text-mac-body outline-none focus-visible:mac-focus-ring",
        // hover / 选中的底色画在圆角伪元素上（对齐 Cupertino Table 的 5px 圆角高亮条），不影响文字
        "before:pointer-events-none before:absolute before:inset-x-1.5 before:-z-10 before:rounded-[5px] before:opacity-0 before:transition-opacity before:duration-100",
        first && last
          ? "before:top-1 before:bottom-1"
          : first
            ? "before:top-1 before:bottom-0.5"
            : last
              ? "before:top-0.5 before:bottom-1"
              : "before:inset-y-0.5",
        selected
          ? "before:bg-mac-selection before:opacity-100 [&_*]:text-white!"
          : "before:bg-mac-content-alternate hover:before:opacity-100"
      )}
      style={style}
      onDoubleClick={() => onOpenMessage(item.messageId)}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2 pr-2">
        <Icon className="size-4 shrink-0 text-mac-label-secondary" />
        <span className="truncate" title={item.filename ?? "附件"}>
          {item.filename ?? "附件"}
        </span>
      </div>
      <span
        className="shrink-0 pr-2 text-right tabular-nums text-mac-label-secondary"
        style={{ width: cols.size }}
      >
        {formatSize(item.size ?? 0)}
      </span>
      <div
        className="relative flex min-w-0 shrink-0 items-center justify-center"
        style={{ width: cols.status }}
        role={refreshing ? "progressbar" : undefined}
        aria-valuemin={refreshing ? 0 : undefined}
        aria-valuemax={refreshing ? 100 : undefined}
        aria-valuenow={refreshing && percent !== null ? percent : undefined}
        aria-label={refreshing ? (status === "prefetching" ? "自动下载中" : "手动下载中") : undefined}
      >
        {/* 状态列：进行中用「来源图标 + 百分比 + 底部 2px 进度线」（窄列也放得下）；
            手动下载 hover 时百分比换成取消按钮，自动预取不可取消（2026-12-15 方案 A） */}
        <div className="flex w-full items-center justify-center gap-1 whitespace-nowrap">
          {downloaded ? (
            <span className="text-mac-green">已下载</span>
          ) : status === "queued" ? (
            <>
              <Clock className="size-3 shrink-0 text-mac-accent/70" />
              <span className="text-mac-label">等待中</span>
            </>
          ) : refreshing ? (
            <>
              {status === "prefetching" ? (
                <CloudArrowDown className="size-3 shrink-0 text-mac-accent/70" />
              ) : (
                <DownloadSimple className="size-3 shrink-0 text-mac-accent" />
              )}
              {percent !== null ? (
                <span
                  className={cn(
                    "tabular-nums text-mac-label",
                    status === "downloading" && "group-hover:hidden"
                  )}
                >
                  {percent}%
                </span>
              ) : (
                <Spinner className="size-3.5 shrink-0 text-mac-accent" />
              )}
              {status === "downloading" ? (
                <button
                  type="button"
                  aria-label="取消下载"
                  onClick={(event) => {
                    event.stopPropagation()
                    onCancel(item)
                  }}
                  className="hidden size-4 shrink-0 items-center justify-center rounded text-mac-label-secondary transition-colors hover:bg-destructive/10 hover:text-destructive group-hover:flex"
                >
                  <X className="size-3" />
                </button>
              ) : null}
            </>
          ) : failed ? (
            <span className="text-mac-red">失败</span>
          ) : status === "lost" ? (
            <span className="text-mac-red">已丢失</span>
          ) : status === "retrying" ? (
            <span className="text-mac-label-secondary">等待重试</span>
          ) : status === "skipped" ? (
            <span className="text-mac-label-secondary">已跳过</span>
          ) : (
            <span className="text-mac-label-secondary">未下载</span>
          )}
        </div>
        {refreshing && percent !== null ? (
          <div
            className={cn(
              "pointer-events-none absolute inset-x-2 bottom-0 h-0.5 overflow-hidden rounded-full",
              selected ? "bg-white/25" : "bg-foreground/10"
            )}
          >
            <div
              className={cn(
                "h-full rounded-full transition-[width] duration-300",
                selected
                  ? "bg-white"
                  : status === "prefetching"
                    ? "bg-primary/60"
                    : "bg-primary"
              )}
              style={{ width: `${percent}%` }}
            />
          </div>
        ) : null}
      </div>
      {/* 操作列常驻：打开 / 定位 / 删除本地副本（复制路径留在右键菜单）；未下载时置灰，唯一副本的删除不可用（2026-12-07） */}
      <div className="flex shrink-0 items-center justify-center gap-0.5" style={{ width: cols.actions }}>
        <RowButton label="打开附件" disabled={!downloaded} onClick={() => onOpen(item)}>
          <ArrowSquareOut className="size-3.5" />
        </RowButton>
        <RowButton
          label="在文件夹中显示"
          disabled={!downloaded}
          onClick={() => onLocate(item, "reveal")}
        >
          <FolderOpen className="size-3.5" />
        </RowButton>
        <RowButton
          label={item.removable ? "删除本地副本" : "本地或归档邮件的附件是唯一副本"}
          disabled={!downloaded || !item.removable}
          onClick={() => onRemove(item)}
        >
          <Trash className="size-3.5" />
        </RowButton>
      </div>
      <span
        className="min-w-0 shrink-0 truncate pl-2"
        style={{ width: cols.message }}
        title={item.subject ?? ""}
      >
        {item.subject || "(无主题)"}
      </span>
      <span
        className="shrink-0 truncate pl-2 text-mac-label-secondary"
        style={{ width: cols.sender }}
        title={item.fromName || item.fromAddr || ""}
      >
        {item.fromName || item.fromAddr || "—"}
      </span>
      <span
        className="shrink-0 truncate pl-2 text-mac-label-secondary"
        style={{ width: cols.folder }}
        title={folderText}
      >
        {folderText}
      </span>
      <span
        className="shrink-0 pl-2 text-right tabular-nums text-mac-label-secondary"
        style={{ width: cols.time }}
        title={formatStamp(item.sentAt)}
      >
        {formatStamp(item.sentAt)}
      </span>
    </div>
  )

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{row}</ContextMenuTrigger>
      <ContextMenuContent className="w-48">
        {selected && selectionCount > 0 ? (
          <>
            <ContextMenuItem
              disabled={!canBatchDownload || batchRunning}
              onSelect={onBatchDownload}
            >
              下载
            </ContextMenuItem>
            <ContextMenuItem disabled={!canBatchSave || batchRunning} onSelect={onBatchSave}>
              保存到…
            </ContextMenuItem>
            <ContextMenuItem
              disabled={!canBatchRemove || batchRunning}
              onSelect={onBatchRemove}
            >
              删除本地副本
            </ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem onSelect={onClearSelection}>取消选择</ContextMenuItem>
          </>
        ) : (
          <>
            {refreshing ? (
              <>
                {status === "downloading" ? (
                  <ContextMenuItem onSelect={() => void mail.attachments.cancelDownload(item.id)}>
                    取消下载
                  </ContextMenuItem>
                ) : null}
                <ContextMenuItem onSelect={() => onOpenMessage(item.messageId)}>
                  打开所属邮件
                </ContextMenuItem>
              </>
            ) : downloaded ? (
              <>
                <ContextMenuItem onSelect={() => onOpen(item)}>打开</ContextMenuItem>
                <ContextMenuItem onSelect={() => onOpenMessage(item.messageId)}>
                  打开所属邮件
                </ContextMenuItem>
                <ContextMenuItem onSelect={() => onLocate(item, "reveal")}>
                  在文件夹中显示
                </ContextMenuItem>
                <ContextMenuItem onSelect={() => onLocate(item, "copy")}>复制文件路径</ContextMenuItem>
                {item.removable ? (
                  <>
                    <ContextMenuSeparator />
                    <ContextMenuItem onSelect={() => onRemove(item)}>删除本地副本</ContextMenuItem>
                  </>
                ) : null}
              </>
            ) : status === "lost" ? (
              <ContextMenuItem onSelect={() => onOpenMessage(item.messageId)}>
                打开所属邮件
              </ContextMenuItem>
            ) : (
              <>
                <ContextMenuItem onSelect={() => onDownload(item)}>
                  {failed ? "重新下载" : "下载"}
                </ContextMenuItem>
                <ContextMenuItem onSelect={() => onOpenMessage(item.messageId)}>
                  打开所属邮件
                </ContextMenuItem>
              </>
            )}
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  )
}

function RowButton({
  label,
  onClick,
  disabled = false,
  children
}: {
  label: string
  onClick: () => void
  disabled?: boolean
  children: ReactNode
}) {
  return (
    <Tip label={label}>
      <button
        type="button"
        aria-label={label}
        disabled={disabled}
        onClick={(event) => {
          event.stopPropagation()
          onClick()
        }}
        className={cn(
          "flex size-6 items-center justify-center rounded-mac-control text-mac-label-secondary transition-colors hover:bg-mac-fill-secondary hover:text-mac-label",
          disabled && "pointer-events-none opacity-30"
        )}
      >
        {children}
      </button>
    </Tip>
  )
}
