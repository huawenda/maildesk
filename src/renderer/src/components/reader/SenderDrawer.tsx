import { useEffect, useRef } from "react"
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet"
import { Spinner } from "@/components/ui/spinner"
import { avatarColor, formatFullTime, initials } from "@/lib/format"
import type { Message } from "@/lib/message"
import { cn } from "@/lib/utils"

/** 该发件人的全部邮件抽屉：跨文件夹搜索结果；当前邮件保持选中样式并滚进可视区。 */
export function SenderDrawer({
  open,
  fromName,
  fromEmail,
  busy,
  messages,
  currentMessageId,
  onOpenChange,
  onNavigate
}: {
  open: boolean
  fromName?: string
  fromEmail: string
  busy: boolean
  messages: Message[]
  currentMessageId?: string
  onOpenChange: (open: boolean) => void
  onNavigate: (message: Message) => void
}) {
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    listRef.current
      ?.querySelector<HTMLElement>('[data-current="true"]')
      ?.scrollIntoView({ block: "nearest" })
  }, [currentMessageId, open])

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="top-[41px]!">
        <SheetTitle className="sr-only">该发件人的全部邮件</SheetTitle>
        <div className="flex h-14 shrink-0 items-center gap-3 border-b border-mac-grid px-4">
          <span
            className="flex size-7 shrink-0 items-center justify-center rounded-full text-mac-subheadline font-semibold text-white"
            style={{ backgroundColor: avatarColor(fromName || fromEmail) }}
          >
            {initials(fromName || fromEmail)}
          </span>
          <div className="min-w-0">
            <div className="truncate text-mac-callout font-medium">{fromName || fromEmail}</div>
            <div className="truncate text-mac-subheadline text-mac-label-secondary">{fromEmail}</div>
          </div>
          <span className="ml-auto shrink-0 text-mac-subheadline tabular-nums text-mac-label-secondary">
            {busy ? "…" : `${messages.length} 封`}
          </span>
        </div>
        <ScrollArea
          className="min-h-0 flex-1"
          viewportRef={listRef}
          viewportClassName="flex flex-col gap-1 p-1.5"
        >
          {busy ? (
            <div className="flex items-center justify-center gap-2 py-8 text-mac-callout text-muted-foreground">
              <Spinner className="size-3.5" /> 正在查找…
            </div>
          ) : messages.length === 0 ? (
            <Empty className="gap-2 p-0 px-3 py-8 text-mac-callout text-muted-foreground">
              <EmptyHeader>
                <EmptyTitle className="text-mac-callout font-normal text-muted-foreground">
                  没有找到其他邮件
                </EmptyTitle>
              </EmptyHeader>
            </Empty>
          ) : (
            messages.map((item) => (
              <button
                key={item.id}
                type="button"
                data-current={item.id === currentMessageId ? "true" : undefined}
                onClick={() => onNavigate(item)}
                className={cn(
                  "flex w-full flex-col gap-1 rounded-mac-item px-3 py-2 text-left transition-colors",
                  // 当前邮件与列表选中行同一口径：实色 mac-selection + 白字
                  item.id === currentMessageId
                    ? "bg-mac-selection [&_*]:text-white! [&_[data-dot]]:bg-white!"
                    : "hover:bg-row-hover"
                )}
              >
                <div className="flex items-center gap-2">
                  {item.unread ? <span data-dot className="size-1.5 shrink-0 rounded-full bg-primary" /> : null}
                  <span
                    className={cn(
                      "truncate text-mac-callout",
                      item.unread ? "font-semibold text-foreground" : "font-medium text-ink-read"
                    )}
                  >
                    {item.subject || "（无主题）"}
                  </span>
                </div>
                {/* 抽屉里不再显示正文摘要，改为完整时间（yyyy年M月d日 周X HH:mm）；已读整行压暗一档，与列表一致 */}
                <div
                  className={cn(
                    "text-mac-subheadline tabular-nums",
                    item.unread ? "text-muted-foreground" : "text-ink-faint"
                  )}
                >
                  {formatFullTime(item.date)}
                </div>
              </button>
            ))
          )}
        </ScrollArea>
      </SheetContent>
    </Sheet>
  )
}
