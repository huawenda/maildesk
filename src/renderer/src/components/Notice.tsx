import { CheckCircle, Warning } from "@phosphor-icons/react"
import { cn } from "@/lib/utils"
import { mail } from "@/lib/ipc"

export type NoticeTone = "neutral" | "error"

/**
 * 轻量提示条：成功/信息用中性样式，只有失败才用红色警告（PRD 6.6）。
 * 自动消失由调用方计时，这里只负责渲染，不加关闭按钮，避免打断阅读。
 */
export function Notice({ message, tone = "error" }: { message: string | null; tone?: NoticeTone }) {
  if (!message) return null
  const error = tone === "error"
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-6 z-50 flex justify-center px-4">
      <div
        role="status"
        aria-live="polite"
        className={cn(
          "pointer-events-auto flex items-center gap-2 rounded-lg bg-popover px-3.5 py-2 text-[13px] text-foreground elevation-menu",
          error && "ring-1 ring-destructive/40"
        )}
      >
        {error ? (
          <Warning className="size-3.5 shrink-0 text-destructive" />
        ) : (
          <CheckCircle className="size-3.5 shrink-0 text-muted-foreground" />
        )}
        <span
          title={message}
          className={cn("max-w-[72ch]", error ? "whitespace-normal break-words" : "truncate")}
        >
          {message}
        </span>
        {error ? (
          <button
            type="button"
            onClick={() => void mail.app.openLogFolder()}
            className="ml-1 shrink-0 rounded px-1.5 py-0.5 text-[11px] text-destructive transition-colors hover:bg-destructive/10"
          >
            日志
          </button>
        ) : null}
      </div>
    </div>
  )
}
