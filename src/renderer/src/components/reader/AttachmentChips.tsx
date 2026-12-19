import {
  ArrowSquareOut,
  Check,
  DownloadSimple,
  FileArchive,
  FileImage,
  FileText,
  FileXls,
  Files
} from "@phosphor-icons/react"
import type { AttachmentStateEvent } from "@shared/types"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger
} from "@/components/ui/context-menu"
import { Spinner } from "@/components/ui/spinner"
import { attachmentDisplayStatus, type AttachmentDisplayStatus } from "@/lib/attachment-status"
import { formatSize } from "@/lib/format"
import type { Attachment } from "@/lib/message"
import type { SaveState } from "@/lib/reader"
import { cn } from "@/lib/utils"

const attachmentIcons = {
  image: FileImage,
  pdf: FileText,
  doc: FileText,
  sheet: FileXls,
  zip: FileArchive,
  other: FileText
} as const

export interface ReaderTransfer {
  status: AttachmentStateEvent["status"]
  source: "manual" | "prefetch"
  error?: string
}

function AttachmentChip({
  attachment,
  status,
  progress,
  onOpen,
  onSave,
  onSaveAll
}: {
  attachment: Attachment
  status: AttachmentDisplayStatus
  /** 下载/保存百分比（0–100），只在进行中时显示 */
  progress?: number
  onOpen: () => void
  onSave: () => void
  onSaveAll: () => void
}) {
  const Icon = attachmentIcons[attachment.type] ?? FileText
  const savable = Boolean(attachment.id)
  const active = status === "prefetching" || status === "downloading" || status === "saving"
  const done = status === "saved" || status === "cached"
  const failed = status === "error"
  const hint = !savable
    ? "演示数据不可打开"
    : status === "prefetching"
      ? "正在自动下载"
      : status === "downloading" || status === "saving"
        ? "正在下载"
        : status === "cached"
          ? "已下载，双击打开"
          : status === "saved"
            ? "已保存，双击打开"
            : "双击打开"
  // 第二行文案与颜色：下载/保存/已缓存/失败各自给一句状态，剩余空间与大小同款
  const meta =
    status === "prefetching"
      ? progress !== undefined
        ? `自动下载中 ${progress}%`
        : "自动下载中…"
      : status === "downloading"
        ? progress !== undefined
          ? `下载中 ${progress}%`
          : "下载中…"
        : status === "saving"
          ? progress !== undefined
            ? `正在保存 ${progress}%`
            : "正在保存…"
          : status === "cached"
            ? "已下载"
            : status === "saved"
              ? "已保存"
              : failed
                ? "下载失败"
                : formatSize(attachment.size)
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <button
          title={`${attachment.name} · ${formatSize(attachment.size)} · ${hint}`}
          onDoubleClick={savable ? onOpen : undefined}
          onKeyDown={(event) => {
            // 卡片视觉上是「双击打开」，但键盘必须能用 Enter / Space（2026-12-03）
            if (!savable) return
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault()
              onOpen()
            }
          }}
          disabled={!savable || status === "saving" || status === "downloading"}
          className={cn(
            // 附件是「文件卡片」而不是灰胶囊：白底 + 1px 结构线 + 主色淡底图标块，
            // 两行文字（文件名 / 大小·状态），和邮件正文的白画布拉开层次但不抢眼。
            "group relative flex h-9 items-center gap-2 overflow-hidden rounded-mac-control border bg-mac-content py-1 pl-1.5 pr-2.5 text-left transition-colors",
            failed ? "border-mac-red/40" : "border-mac-border",
            savable && "hover:border-mac-accent/40 hover:bg-mac-fill-quaternary",
            !savable && "cursor-default"
          )}
        >
          <span
            className={cn(
              "flex size-6 shrink-0 items-center justify-center rounded-[5px] transition-colors",
              failed
                ? "bg-mac-red/10 text-mac-red"
                : done
                  ? "bg-mac-green/10 text-mac-green"
                  : "bg-mac-accent/10 text-mac-accent",
              savable && !active && "group-hover:bg-mac-accent/15"
            )}
          >
            {active ? (
              progress !== undefined ? (
                <span className="text-mac-caption leading-none tabular-nums">{progress}%</span>
              ) : (
                <Spinner className="size-3.5" />
              )
            ) : done ? (
              <Check className="size-3.5" />
            ) : (
              <Icon className="size-3.5" />
            )}
          </span>
          <span className="flex min-w-0 flex-col">
            <span className="max-w-[220px] truncate text-mac-callout leading-[14px] text-mac-label">
              {attachment.name}
            </span>
            <span
              className={cn(
                "text-mac-subheadline leading-[13px] tabular-nums",
                failed
                  ? "text-mac-red"
                  : done
                    ? "text-mac-green"
                    : active
                      ? "text-mac-accent"
                      : "text-mac-label-secondary"
              )}
            >
              {meta}
            </span>
          </span>
          {active && progress !== undefined ? (
            <span aria-hidden className="absolute inset-x-0 bottom-0 h-[2px] bg-mac-accent/15">
              <span
                className="block h-full bg-mac-accent transition-[width] duration-150 ease-out"
                style={{ width: `${progress}%` }}
              />
            </span>
          ) : null}
        </button>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem disabled={!savable} onSelect={onOpen}>
          <ArrowSquareOut className="size-4" />
          {status === "cached" || status === "saved" ? "打开" : "下载并打开"}
        </ContextMenuItem>
        <ContextMenuItem disabled={!savable} onSelect={onSave}>
          <DownloadSimple className="size-4" />
          保存…
        </ContextMenuItem>
        <ContextMenuItem disabled={!savable} onSelect={onSaveAll}>
          <Files className="size-4" />
          保存全部…
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}

/** 附件卡片行：读主进程状态 + 本地保存状态合并成每个附件的展示状态与进度。 */
export function AttachmentChips({
  attachments,
  hiddenCount,
  transfers,
  saveStates,
  downloadProgress,
  onShowAll,
  onOpen,
  onSave,
  onSaveAll
}: {
  attachments: Attachment[]
  hiddenCount: number
  transfers: Record<string, ReaderTransfer>
  saveStates: Record<string, SaveState>
  downloadProgress: Record<string, number>
  onShowAll: () => void
  onOpen: (attachment: Attachment) => void
  onSave: (attachment: Attachment) => void
  onSaveAll: () => void
}) {
  return (
    <>
      {attachments.map((attachment) => {
        const id = attachment.id
        const transfer = id ? transfers[id] : undefined
        const removed = transfer?.status === "removed"
        const active = transfer?.status === "downloading" || transfer?.status === "prefetching"
        const saved =
          (id ? saveStates[id] === "saved" : false) || (!removed && Boolean(attachment.localPath))
        const status = attachmentDisplayStatus({
          transferStatus: transfer?.status,
          saving: Boolean(id && saveStates[id] === "saving"),
          saved,
          cached: attachment.cachedAt !== null && !removed
        })
        const progress =
          active || status === "saving" ? (id ? downloadProgress[id] : undefined) : undefined
        return (
          <AttachmentChip
            key={attachment.id ?? attachment.name}
            attachment={attachment}
            status={status}
            progress={progress}
            onOpen={() => onOpen(attachment)}
            onSave={() => onSave(attachment)}
            onSaveAll={onSaveAll}
          />
        )
      })}
      {hiddenCount > 0 ? (
        <button
          onClick={onShowAll}
          className="flex h-9 items-center rounded-lg border border-dashed border-border px-3 text-mac-subheadline text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground"
        >
          +{hiddenCount} 个附件
        </button>
      ) : null}
    </>
  )
}
