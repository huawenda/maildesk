import * as React from "react"
import { cn } from "@/lib/utils"

/**
 * shadcn 的 Input，按本项目的语义 token 调整过：
 * 白底 + --input 边框（浅色下灰底会被当成禁用态，2026-12-04 用户反馈），
 * hover 边框加深、聚焦只换主色边框。
 */
function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        "h-9 w-full min-w-0 rounded-lg border border-input bg-card px-2.5 py-1 text-[13px] text-foreground transition-colors outline-none",
        "placeholder:text-muted-foreground/70 selection:bg-primary selection:text-primary-foreground",
        "file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-[12.5px] file:font-medium file:text-foreground",
        "hover:border-foreground/25",
        "focus-visible:border-primary",
        "disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50",
        "aria-invalid:border-destructive",
        className
      )}
      {...props}
    />
  )
}

export { Input }
