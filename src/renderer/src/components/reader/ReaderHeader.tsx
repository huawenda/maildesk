import { Fragment } from "react"
import {
  ArrowsOutLineHorizontal,
  Check,
  Copy,
  DotsThree,
  DownloadSimple,
  Envelope,
  EnvelopeOpen,
  FolderSimple,
  Lightning,
  PushPin,
  SidebarSimple,
  Trash
} from "@phosphor-icons/react"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu"
import { Spinner } from "@/components/ui/spinner"
import { Tip } from "@/components/ui/tooltip"
import { ReaderRecipients } from "@/components/reader/ReaderRecipients"
import { avatarColor, formatFullTime, initials } from "@/lib/format"
import type { Message } from "@/lib/message"
import type { SaveState } from "@/lib/reader"
import { cn } from "@/lib/utils"

export function ReaderHeader({
  message,
  ownName,
  ownEmail,
  fitWidth,
  saveAllState,
  senderOpen,
  moveTargets,
  permanentDelete,
  onToggleStar,
  onToggleUnread,
  onToggleFitWidth,
  onSaveAllAttachments,
  onRequestTransfer,
  onMove,
  onDelete,
  onOpenSenderDrawer
}: {
  message: Message
  ownName?: string
  ownEmail?: string
  fitWidth: boolean
  saveAllState: SaveState | null
  senderOpen: boolean
  moveTargets: { id: string; label: string; dividerBefore?: boolean; local?: boolean }[]
  permanentDelete: boolean
  onToggleStar: () => void
  onToggleUnread: () => void
  onToggleFitWidth?: () => void
  onSaveAllAttachments: () => void
  onRequestTransfer?: (mode: "move" | "copy", ids: string[]) => void
  onMove: (id: string, folderId: string) => void
  onDelete: () => void
  onOpenSenderDrawer: () => void
}) {
  return (
    <>
      <h2 className="text-mac-title-1 font-semibold leading-[30px] tracking-[-0.01em]">
        {message.subject || "（无主题）"}
      </h2>

      {/* 头像与右侧两行（姓名/图标、邮箱/时间）整体垂直居中，不要顶对齐 */}
      <div className="mt-4 flex items-center gap-3">
        <span
          className="flex size-8 shrink-0 items-center justify-center rounded-full text-mac-callout font-semibold text-white"
          style={{ backgroundColor: avatarColor(message.fromName || message.fromEmail) }}
        >
          {initials(message.fromName || message.fromEmail)}
        </span>
        <div className="min-w-0 flex-1">
          {/* 第一行：发件人姓名 + 操作图标；第二行：邮箱地址 + 时间 */}
          <div className="flex items-center gap-3">
            <span className="min-w-0 truncate text-[14px] font-medium">
              {message.fromName || message.fromEmail}
            </span>
            <div className="ml-auto flex shrink-0 items-center gap-0.5">
              <Tip label={message.starred ? "取消置顶 (S)" : "置顶 (S)"}>
                <button
                  aria-label={message.starred ? "取消置顶" : "置顶"}
                  aria-pressed={message.starred}
                  onClick={onToggleStar}
                  className={cn(
                    "flex size-7 items-center justify-center rounded-mac-control transition-colors hover:bg-mac-fill-secondary",
                    message.starred ? "text-mac-accent" : "text-mac-label-secondary hover:text-mac-label"
                  )}
                >
                  <PushPin className="size-4" weight={message.starred ? "fill" : "regular"} />
                </button>
              </Tip>
              <Tip label="标记未读 (U)">
                <button
                  aria-label="标记未读"
                  onClick={onToggleUnread}
                  className="flex size-7 items-center justify-center rounded-mac-control text-mac-label-secondary transition-colors hover:bg-mac-fill-secondary hover:text-mac-label"
                >
                  {message.unread ? <Envelope className="size-4" /> : <EnvelopeOpen className="size-4" />}
                </button>
              </Tip>
              <Tip label={fitWidth ? "恢复原始宽度" : "适配宽度"}>
                <button
                  aria-label={fitWidth ? "恢复原始宽度" : "适配宽度"}
                  aria-pressed={fitWidth}
                  onClick={() => onToggleFitWidth?.()}
                  disabled={!onToggleFitWidth}
                  className={cn(
                    "flex size-7 items-center justify-center rounded-mac-control transition-colors hover:bg-mac-fill-secondary disabled:cursor-default",
                    fitWidth ? "text-mac-accent" : "text-mac-label-secondary hover:text-mac-label"
                  )}
                >
                  <ArrowsOutLineHorizontal className="size-4" />
                </button>
              </Tip>
              <DropdownMenu>
                <Tip label="更多操作">
                  <DropdownMenuTrigger asChild>
                    <button
                      aria-label="更多操作"
                      className="flex size-7 items-center justify-center rounded-mac-control text-mac-label-secondary transition-colors hover:bg-mac-fill-secondary hover:text-mac-label data-[popup-open]:bg-mac-fill-secondary data-[popup-open]:text-mac-label"
                    >
                      <DotsThree className="size-4" weight="bold" />
                    </button>
                  </DropdownMenuTrigger>
                </Tip>
                <DropdownMenuContent align="end" className="w-52">
                  <DropdownMenuItem
                    disabled={message.attachments.length === 0 || saveAllState === "saving"}
                    onSelect={onSaveAllAttachments}
                  >
                    {saveAllState === "saving" ? (
                      <>
                        <Spinner className="size-3.5" />
                        正在保存附件…
                      </>
                    ) : saveAllState === "saved" ? (
                      <>
                        <Check className="size-3.5 text-success" />
                        附件已保存
                      </>
                    ) : (
                      <>
                        <DownloadSimple className="size-3.5" />
                        保存全部附件
                      </>
                    )}
                  </DropdownMenuItem>
                  {onRequestTransfer ? (
                    <>
                      <DropdownMenuItem onSelect={() => onRequestTransfer("move", [message.id])}>
                        <FolderSimple className="size-3.5" />
                        移动到文件夹…
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => onRequestTransfer("copy", [message.id])}>
                        <Copy className="size-3.5" />
                        复制到文件夹…
                      </DropdownMenuItem>
                    </>
                  ) : null}
                  <DropdownMenuSub>
                    <DropdownMenuSubTrigger>
                      <Lightning className="size-3.5" />
                      快速移动
                    </DropdownMenuSubTrigger>
                    <DropdownMenuSubContent className="max-h-[60vh] w-56 overflow-y-auto">
                      {moveTargets.length === 0 ? <DropdownMenuItem disabled>没有其他文件夹</DropdownMenuItem> : null}
                      {moveTargets.some((folder) => !folder.local) ? (
                        <DropdownMenuLabel
                          className="truncate px-2 py-1 text-mac-subheadline font-medium text-muted-foreground"
                          title={ownEmail}
                        >
                          {ownEmail || "当前账户"}
                        </DropdownMenuLabel>
                      ) : null}
                      {moveTargets
                        .filter((folder) => !folder.local)
                        .map((folder) => (
                          <Fragment key={folder.id}>
                            {folder.dividerBefore ? <DropdownMenuSeparator /> : null}
                            <DropdownMenuItem onSelect={() => onMove(message.id, folder.id)}>
                              {folder.label}
                            </DropdownMenuItem>
                          </Fragment>
                        ))}
                      {moveTargets.some((folder) => folder.local) ? (
                        <>
                          <DropdownMenuSeparator />
                          <DropdownMenuLabel className="flex items-center justify-between px-2 py-1 text-mac-subheadline font-medium text-muted-foreground">
                            <span>MailDesk</span>
                            <span className="text-mac-subheadline font-normal">会删服务器副本</span>
                          </DropdownMenuLabel>
                          {moveTargets
                            .filter((folder) => folder.local)
                            .map((folder) => (
                              <DropdownMenuItem key={folder.id} onSelect={() => onMove(message.id, folder.id)}>
                                {folder.label}
                              </DropdownMenuItem>
                            ))}
                        </>
                      ) : null}
                    </DropdownMenuSubContent>
                  </DropdownMenuSub>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={onDelete} className="text-destructive">
                    <Trash className="size-3.5" />
                    {permanentDelete ? "永久删除" : "移到已删除"}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              <Tip label="查看该发件人的全部邮件">
                <button
                  aria-label="查看该发件人的全部邮件"
                  onClick={onOpenSenderDrawer}
                  className={cn(
                    "flex size-7 items-center justify-center rounded-md transition-colors hover:bg-row-hover",
                    senderOpen ? "text-primary" : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  <SidebarSimple className="size-4" />
                </button>
              </Tip>
            </div>
          </div>
          <div className="mt-0.5 flex items-center gap-3">
            <span className="min-w-0 truncate text-mac-callout text-muted-foreground">{message.fromEmail}</span>
            <span className="ml-auto shrink-0 text-mac-callout tabular-nums text-muted-foreground">
              {formatFullTime(message.date)}
            </span>
          </div>
        </div>
      </div>

      <ReaderRecipients message={message} ownName={ownName} ownEmail={ownEmail} />
    </>
  )
}
