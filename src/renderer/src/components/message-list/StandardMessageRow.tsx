import { Archive, Paperclip } from "@phosphor-icons/react"
import { Highlighted } from "@/components/message-list/Highlighted"
import type { RowProps } from "@/components/message-list/MessageRow"
import { avatarColor, formatListTime, initials } from "@/lib/format"
import { cn } from "@/lib/utils"

/** 标准视图：默认两行（发件人 + 主题）；开启三行后展示摘要。 */
export function StandardMessageRow({
  message,
  selected,
  showSnippet,
  showTime,
  highlightQuery,
  highlightScope,
  onSelect,
  onOpenTab
}: RowProps) {
  const read = !message.unread
  const mutedText = read ? "text-ink-faint" : "text-muted-foreground"
  const sender = message.fromName || message.fromEmail
  const highlightIn = (field: "sender" | "subject" | "snippet") => {
    if (!highlightQuery) return false
    if (highlightScope === "from") return field === "sender"
    if (highlightScope === "subject") return field === "subject"
    if (highlightScope === "body") return field === "snippet"
    return false
  }
  // 标准视图默认只展示「发件人 + 主题」，附件挤在主题行右侧；开启三行后才是完整三行（含摘要）
  const indicators = (
    <span className="ml-auto flex shrink-0 items-center gap-1.5">
      {message.archived ? <Archive className={cn("size-3.5", mutedText)} aria-label="已存档（仅本地）" /> : null}
      {message.hasAttachments ? <Paperclip className={cn("size-3.5", mutedText)} /> : null}
    </span>
  )

  return (
    <div
      id={`msg-${message.id}`}
      role="option"
      aria-selected={selected}
      onClick={(event) => onSelect(message.id, event.ctrlKey || event.metaKey, event.shiftKey)}
      onDoubleClick={() => onOpenTab?.(message.id)}
      className={cn(
        "group isolate relative flex h-full w-full cursor-default select-none items-center gap-3 pl-2 pr-3 text-left before:pointer-events-none before:absolute before:-z-10 before:inset-x-1 before:inset-y-[2px] before:rounded-lg",
        selected
          ? "before:bg-mac-selection [&_*]:text-white! [&_[data-dot]]:bg-white!"
          : "hover:before:bg-row-hover"
      )}
    >
      <span
        className={cn(
          "flex shrink-0 items-center justify-center rounded-full font-semibold text-white",
          "size-7 text-mac-subheadline",
          read && "opacity-60"
        )}
        style={{ backgroundColor: avatarColor(sender) }}
      >
        {initials(sender)}
      </span>

      <div className="flex min-w-0 flex-1 flex-col justify-center gap-[3px]">
        <div className="flex items-center gap-2">
          {/* 未读点占据行首槽位：有标记时由标记对齐文字列，名字随之后移 */}
          {message.unread ? <span data-dot className="size-1.5 shrink-0 rounded-full bg-primary" /> : null}
          <span
            className={cn(
              "truncate font-medium text-mac-body",
              read ? "text-ink-read" : "text-foreground"
            )}
          >
            {highlightIn("sender") ? (
              <Highlighted text={sender} query={highlightQuery as string} selected={selected} />
            ) : (
              sender
            )}
          </span>
          <span className={cn("ml-auto shrink-0 tabular-nums text-mac-callout", mutedText)}>
            {formatListTime(message.date, { withTime: showTime })}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <span
            className={cn(
              "truncate text-[14px] leading-5",
              message.unread ? "font-semibold" : "font-normal",
              read ? "text-ink-read" : "text-foreground"
            )}
          >
            {highlightIn("subject") ? (
              <Highlighted
                text={message.subject || "（无主题）"}
                query={highlightQuery as string}
                selected={selected}
              />
            ) : (
              message.subject || "（无主题）"
            )}
          </span>
          {showSnippet ? null : indicators}
        </div>

        {showSnippet ? (
          <div className="flex items-center gap-2">
            <span className={cn("truncate text-mac-body", mutedText)}>
              {highlightIn("snippet") ? (
                <Highlighted text={message.snippet} query={highlightQuery as string} selected={selected} />
              ) : (
                message.snippet
              )}
            </span>
            {indicators}
          </div>
        ) : null}
      </div>
    </div>
  )
}
