import * as React from "react"
import { X } from "@phosphor-icons/react"
import { Dialog as SheetPrimitive } from "@base-ui/react/dialog"
import { cn } from "@/lib/utils"

/**
 * Cupertino 的 macOS Sheet（Base UI Dialog，从边缘滑入）。
 * 与官方差异：遮罩默认透明（沿用项目红线，阅读区保持可见），默认不放关闭按钮，
 * 右侧宽度固定 320（发件人抽屉口径）；需要暗色/关闭键的调用点自行传 className。
 */

function Sheet({ ...props }: SheetPrimitive.Root.Props) {
  return <SheetPrimitive.Root data-slot="sheet" {...props} />
}

function SheetTrigger({ ...props }: SheetPrimitive.Trigger.Props) {
  return <SheetPrimitive.Trigger data-slot="sheet-trigger" {...props} />
}

function SheetClose({ ...props }: SheetPrimitive.Close.Props) {
  return <SheetPrimitive.Close data-slot="sheet-close" {...props} />
}

function SheetPortal({ ...props }: SheetPrimitive.Portal.Props) {
  return <SheetPrimitive.Portal data-slot="sheet-portal" {...props} />
}

function SheetOverlay({ className, ...props }: SheetPrimitive.Backdrop.Props) {
  // 不吃背景、不做模糊：只保留一层透明命中区，接「点弹层外关闭」。
  return <SheetPrimitive.Backdrop data-slot="sheet-overlay" className={cn("fixed inset-0 z-40", className)} {...props} />
}

function SheetContent({
  className,
  children,
  side = "right",
  showCloseButton = false,
  ...props
}: SheetPrimitive.Popup.Props & {
  side?: "top" | "right" | "bottom" | "left"
  showCloseButton?: boolean
}) {
  return (
    <SheetPortal>
      <SheetOverlay />
      <SheetPrimitive.Popup
        data-slot="sheet-content"
        className={cn(
          "fixed z-50 flex flex-col overflow-hidden bg-mac-content text-mac-label shadow-mac-popover outline-none",
          "transition-[transform,opacity] duration-300 ease-out will-change-transform data-[starting-style]:opacity-0 data-[ending-style]:opacity-0",
          side === "right" &&
            "inset-y-0 right-0 w-[320px] max-w-full data-[starting-style]:translate-x-full data-[ending-style]:translate-x-full",
          side === "left" &&
            "inset-y-0 left-0 w-[320px] max-w-full data-[starting-style]:-translate-x-full data-[ending-style]:-translate-x-full",
          side === "top" &&
            "inset-x-0 top-0 h-auto data-[starting-style]:-translate-y-full data-[ending-style]:-translate-y-full",
          side === "bottom" &&
            "inset-x-0 bottom-0 h-auto data-[starting-style]:translate-y-full data-[ending-style]:translate-y-full",
          className
        )}
        {...props}
      >
        {children}
        {showCloseButton ? (
          <SheetPrimitive.Close
            aria-label="关闭"
            className="absolute right-3 top-3 flex size-6 items-center justify-center rounded-mac-control text-mac-label-secondary transition-colors hover:bg-mac-fill-secondary hover:text-mac-label"
          >
            <X className="size-3.5" />
          </SheetPrimitive.Close>
        ) : null}
      </SheetPrimitive.Popup>
    </SheetPortal>
  )
}

function SheetHeader({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="sheet-header" className={cn("flex flex-col gap-1 p-4", className)} {...props} />
}

function SheetTitle({ className, ...props }: SheetPrimitive.Title.Props) {
  return (
    <SheetPrimitive.Title
      data-slot="sheet-title"
      className={cn("text-mac-title-3 font-semibold text-mac-label", className)}
      {...props}
    />
  )
}

function SheetDescription({ className, ...props }: SheetPrimitive.Description.Props) {
  return (
    <SheetPrimitive.Description
      data-slot="sheet-description"
      className={cn("text-mac-body text-mac-label-secondary", className)}
      {...props}
    />
  )
}

export {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetOverlay,
  SheetPortal,
  SheetTitle,
  SheetTrigger,
}
