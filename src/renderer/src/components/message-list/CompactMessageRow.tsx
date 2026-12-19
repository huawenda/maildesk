import { Archive, Paperclip } from "@phosphor-icons/react"
import { Tip } from "@/components/ui/tooltip"
import { Highlighted } from "@/components/message-list/Highlighted"
import type { RowProps } from "@/components/message-list/MessageRow"
import { COL_ATTACH, COL_STATUS } from "@/lib/message-list-cols"
import { formatCompactTime, formatSizeCompact } from "@/lib/format"
import { cn } from "@/lib/utils"

/** 紧凑视图：Foxmail 式表格式单行，不再显示头像与摘要。 */
export function CompactMessageRow({
  message,
  selected,
  cols,
  dateWithWeekday,
  folderName,
  highlightQuery,
  highlightScope,
  onSelect,
  onSetRead,
  onOpenTab
}: RowProps) {
  // 已读行整体降一档明度（头像、发件人、主题、摘要、时间一起变淡），未读行保持原亮度
  const read = !message.unread
  const mutedText = read ? "text-ink-faint" : "text-muted-foreground"
  const sender = message.fromName || message.fromEmail
  // 只在搜索态高亮：范围决定标哪个字段（收件人不在列表展示，所以 to 不高亮）
  const highlightIn = (field: "sender" | "subject" | "snippet") => {
    if (!highlightQuery) return false
    if (highlightScope === "from") return field === "sender"
    if (highlightScope === "subject") return field === "subject"
    if (highlightScope === "body") return field === "snippet"
    return false
  }
  // 主题列的文字层次：日期、大小两列与它完全一致（字号 12.5、同样的已读/未读/选中明度）
  const subjectText = read ? "text-ink-read" : "text-foreground"

  return (
    <div
      id={`msg-${message.id}`}
      role="option"
      aria-selected={selected}
      onClick={(event) => onSelect(message.id, event.ctrlKey || event.metaKey, event.shiftKey)}
      onDoubleClick={() => onOpenTab?.(message.id)}
      className={cn(
        // 行分隔线用伪元素，左右内缩 8px：不与列表左右框线相交（2026-12-07 用户要求）；
        // hover / 选中改成内缩圆角块（对齐附件页 Cupertino Table 的高亮条），不再通栏（2026-12-07）
        "group isolate relative flex h-full w-full cursor-default select-none items-center text-left before:pointer-events-none before:absolute before:-z-10 before:inset-x-1.5 before:inset-y-[2px] before:rounded-[5px] after:pointer-events-none after:absolute after:inset-x-2 after:bottom-0 after:h-px after:bg-row-line",
        selected
          ? "before:bg-mac-selection [&_*]:text-white! [&_[data-dot]]:bg-white!"
          : "hover:before:bg-row-hover"
      )}
    >
      {/* 读取状态与附件各占一列（Foxmail 口径），未读点与回形针不再挤在一个槽里。
          紧凑模式每行都有圆点：未读蓝、已读灰，点圆点直接切换已读/未读（不选中该行） */}
      <span className={cn("flex shrink-0 items-center justify-center", COL_STATUS)}>
        <Tip label={message.unread ? "标为已读" : "标为未读"}>
          <button
            type="button"
            tabIndex={selected ? 0 : -1}
            aria-label={message.unread ? "标为已读" : "标为未读"}
            onClick={(event) => {
              event.stopPropagation()
              onSetRead?.(message.id, message.unread)
            }}
            className="flex size-full items-center justify-center rounded-sm outline-none focus-visible:mac-focus-ring"
          >
            <span
              data-dot
              className={cn(
                "size-[9px] rounded-full transition-colors duration-[120ms]",
                message.unread ? "bg-mac-accent" : "bg-dot-read hover:bg-ink-faint"
              )}
            />
          </button>
        </Tip>
      </span>
      <span
        title={sender}
        className={cn(
          "shrink-0 truncate pl-2 text-mac-callout",
          read ? "text-ink-read" : "text-foreground",
          message.unread && !selected && "font-medium"
        )}
        style={{ width: cols.sender }}
      >
        {highlightIn("sender") ? (
          <Highlighted text={sender} query={highlightQuery as string} selected={selected} />
        ) : (
          sender
        )}
      </span>
      <span
        title={message.subject || "（无主题）"}
        className={cn(
          "min-w-0 flex-1 truncate pl-2 text-mac-callout",
          message.unread ? "font-semibold" : "font-normal",
          subjectText
        )}
      >
        {highlightIn("subject") ? (
          <Highlighted text={message.subject || "（无主题）"} query={highlightQuery as string} selected={selected} />
        ) : (
          message.subject || "（无主题）"
        )}
      </span>
      <span
        className={cn(
          "shrink-0 overflow-hidden whitespace-nowrap pr-1.5 text-right text-mac-callout tabular-nums",
          subjectText
        )}
        style={{ width: cols.date }}
      >
        {formatCompactTime(message.date, dateWithWeekday)}
      </span>
      <span
        className={cn(
          "shrink-0 overflow-hidden whitespace-nowrap pr-2 text-right text-mac-callout tabular-nums",
          subjectText
        )}
        style={{ width: cols.size }}
      >
        {formatSizeCompact(message.size)}
      </span>
      {folderName === undefined ? null : (
        <span
          title={folderName}
          className={cn("shrink-0 truncate px-2 text-right text-mac-subheadline", mutedText)}
          style={{ width: cols.folder }}
        >
          {folderName}
        </span>
      )}
      {/* 附件 / 存档标记固定在最后一列（2026-12-07 用户要求） */}
      <span className={cn("flex shrink-0 items-center justify-center gap-1", COL_ATTACH)}>
        {message.archived ? <Archive className={cn("size-3", mutedText)} aria-label="已存档（仅本地）" /> : null}
        {message.hasAttachments ? <Paperclip className={cn("size-3", mutedText)} /> : null}
      </span>
    </div>
  )
}
