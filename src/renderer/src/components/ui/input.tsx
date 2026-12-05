import * as React from "react"
import { cn } from "@/lib/utils"

/**
 * Cupertino 的 macOS 文本框：6px 圆角、发丝边框、聚焦时主色光晕。
 * 默认用 large（28px）而不是 medium（24px），在账户/文件夹这类表单里更好点。
 */
function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        "h-7 w-full min-w-0 rounded-[6px] bg-mac-field px-2 text-mac-body font-medium text-mac-label outline-none transition-[box-shadow]",
        "shadow-[0_0_0_1px_var(--mac-field-border)]",
        "placeholder:font-normal placeholder:text-mac-label-tertiary",
        "focus-visible:shadow-[0_0_0_1px_var(--mac-field-border),0_0_0_3.5px_color-mix(in_srgb,var(--mac-accent)_50%,transparent),inset_0_0_0_1px_color-mix(in_srgb,var(--mac-accent)_50%,transparent)]",
        "aria-invalid:shadow-[0_0_0_3.5px_color-mix(in_srgb,var(--mac-red)_50%,transparent)]",
        "selection:bg-mac-accent/30",
        "file:inline-flex file:h-5 file:border-0 file:bg-transparent file:text-mac-body file:font-medium file:text-mac-label",
        "disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50",
        className
      )}
      {...props}
    />
  )
}

export { Input }
