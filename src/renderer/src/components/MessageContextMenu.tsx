import { FolderSimple, Envelope, Checks, EnvelopeOpen, PushPin, ShieldWarning, Trash, ArrowUUpLeft, Copy } from "@phosphor-icons/react"
import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger
} from "@/components/ui/context-menu"
import type { Message } from "@/lib/message"

/** 邮件行右键菜单：标为未读 / 置顶 / 标为垃圾邮件 / 移动到… / 删除（置顶复用 starred 标记） */
export function MessageContextMenu({
  message,
  junkFolderId,
  permanentDelete,
  onSetRead,
  onMarkAllRead,
  onToggleStar,
  onMove,
  onDelete,
  onRestore,
  onRequestTransfer
}: {
  message: Message
  junkFolderId?: string
  permanentDelete?: boolean
  onSetRead?: (id: string, read: boolean) => void
  /** 整个当前列表标为已读（右键菜单项 + Shift+U） */
  onMarkAllRead?: () => void
  onToggleStar?: (id: string) => void
  onMove?: (id: string, folderId: string) => void
  onDelete?: (id: string) => void
  onRestore?: (id: string) => void
  /** 打开「移动 / 复制到文件夹」弹窗 */
  onRequestTransfer?: (mode: "move" | "copy") => void
}) {
  return (
    <ContextMenuContent>
      <ContextMenuItem onSelect={() => onSetRead?.(message.id, message.unread)}>
        {message.unread ? <EnvelopeOpen className="size-4" /> : <Envelope className="size-4" />}
        {message.unread ? "标为已读" : "标为未读"}
        {message.unread ? null : <ContextMenuShortcut>U</ContextMenuShortcut>}
      </ContextMenuItem>
      {onMarkAllRead ? (
        <ContextMenuItem onSelect={onMarkAllRead}>
          <Checks className="size-4" />
          全部标为已读
          <ContextMenuShortcut>Shift+U</ContextMenuShortcut>
        </ContextMenuItem>
      ) : null}
      <ContextMenuItem onSelect={() => onToggleStar?.(message.id)}>
        <PushPin className="size-4" weight={message.starred ? "fill" : "regular"} />
        {message.starred ? "取消置顶" : "置顶"}
        <ContextMenuShortcut>S</ContextMenuShortcut>
      </ContextMenuItem>
      {junkFolderId ? (
        <ContextMenuItem onSelect={() => onMove?.(message.id, junkFolderId)}>
          <ShieldWarning className="size-4" />
          标为垃圾邮件
        </ContextMenuItem>
      ) : null}
      {onRequestTransfer ? (
        <ContextMenuSub>
          <ContextMenuSubTrigger>
            <FolderSimple className="size-4" />
            移动到…
          </ContextMenuSubTrigger>
          <ContextMenuSubContent className="min-w-[12rem]">
            <ContextMenuItem onSelect={() => onRequestTransfer("move")}>
              <FolderSimple className="size-4" />
              移动到文件夹…
            </ContextMenuItem>
            <ContextMenuItem onSelect={() => onRequestTransfer("copy")}>
              <Copy className="size-4" />
              复制到文件夹…
            </ContextMenuItem>
          </ContextMenuSubContent>
        </ContextMenuSub>
      ) : null}
      {permanentDelete && onRestore ? (
        <ContextMenuItem onSelect={() => onRestore(message.id)}>
          <ArrowUUpLeft className="size-4" />
          复原
        </ContextMenuItem>
      ) : null}
      <ContextMenuSeparator />
      <ContextMenuItem variant="destructive" onSelect={() => onDelete?.(message.id)}>
        <Trash className="size-4" />
        {permanentDelete ? "永久删除" : "删除"}
        <ContextMenuShortcut>Delete</ContextMenuShortcut>
      </ContextMenuItem>
    </ContextMenuContent>
  )
}
