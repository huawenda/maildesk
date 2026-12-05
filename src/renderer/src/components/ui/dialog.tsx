import * as React from "react"
import { X } from "@phosphor-icons/react"
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"
import { cn } from "@/lib/utils"

/**
 * Cupertino 的 macOS 窗口式弹窗（Base UI）。
 * 遮罩保持项目红线：默认透明命中区，只有 `dimmed` 的强制流程才压暗 + 模糊。
 * `blockOutsideClose` / `onEscapeKeyDown` 仍按原调用口径工作：由 Dialog 根节点
 * 在关闭前查一次 guard，避免把这两个行为散落到每个业务弹窗。
 */

type DialogGuard = { blockOutside: boolean; blockEscape: boolean }
const DialogGuardContext = React.createContext<React.RefObject<DialogGuard> | null>(null)

function Dialog({ open, onOpenChange, ...props }: DialogPrimitive.Root.Props) {
  const guard = React.useRef<DialogGuard>({ blockOutside: false, blockEscape: false })
  return (
    <DialogGuardContext.Provider value={guard}>
      <DialogPrimitive.Root
        open={open}
        onOpenChange={(next, details) => {
          if (!next) {
            if (details.reason === "outside-press" && guard.current.blockOutside) return
            if (details.reason === "escape-key" && guard.current.blockEscape) return
          }
          onOpenChange?.(next, details)
        }}
        {...props}
      />
    </DialogGuardContext.Provider>
  )
}

function DialogTrigger({ ...props }: DialogPrimitive.Trigger.Props) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />
}

function DialogPortal({ ...props }: DialogPrimitive.Portal.Props) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />
}

function DialogClose({ ...props }: DialogPrimitive.Close.Props) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />
}

function DialogOverlay({ className, ...props }: DialogPrimitive.Backdrop.Props) {
  // 不吃背景、不做模糊：只保留一层透明命中区，用来接「点弹层外关闭」。
  return <DialogPrimitive.Backdrop data-slot="dialog-overlay" className={cn("fixed inset-0 z-40", className)} {...props} />
}

function DialogContent({
  className,
  children,
  showCloseButton = false,
  blockOutsideClose = false,
  dimmed = false,
  onEscapeKeyDown,
  ...props
}: DialogPrimitive.Popup.Props & {
  showCloseButton?: boolean
  /** 有未保存改动时传 true：点遮罩不关闭（Esc / 取消按钮不受影响） */
  blockOutsideClose?: boolean
  /** 给遮罩加模糊 + 轻微压暗（只给「首次没有账户」这类强制流程用，普通弹窗保持透明） */
  dimmed?: boolean
  /** 兼容旧调用口径：传了就阻止 Esc 关闭（这些调用点都只用于忙/必填场景） */
  onEscapeKeyDown?: (event: KeyboardEvent) => void
}) {
  const guard = React.useContext(DialogGuardContext)
  const [element, setElement] = React.useState<HTMLDivElement | null>(null)
  const contentRef = React.useRef<HTMLDivElement | null>(null)

  React.useEffect(() => {
    if (!guard) return
    guard.current.blockOutside = blockOutsideClose
    guard.current.blockEscape = Boolean(onEscapeKeyDown)
  }, [guard, blockOutsideClose, onEscapeKeyDown])

  const setContentRef = React.useCallback((node: HTMLDivElement | null) => {
    contentRef.current = node
    setElement(node)
  }, [])

  // 居中弹窗按整数像素定位：top/left 直接取整，不用 translate(-50%)。
  // 半像素位置会让 1px 标题线被抗锯齿摊成两行（账户 vs 设置），窗口缩放或内容改高时重算。
  React.useLayoutEffect(() => {
    if (!element) return
    let frame = 0
    const place = () => {
      const left = Math.round((window.innerWidth - element.offsetWidth) / 2)
      const top = Math.round((window.innerHeight - element.offsetHeight) / 2)
      element.style.left = `${left}px`
      element.style.top = `${top}px`
      element.style.setProperty("translate", "none")
    }
    const schedule = () => {
      if (frame) cancelAnimationFrame(frame)
      frame = requestAnimationFrame(place)
    }
    place()
    const observer = new ResizeObserver(schedule)
    observer.observe(element)
    window.addEventListener("resize", schedule)
    return () => {
      observer.disconnect()
      window.removeEventListener("resize", schedule)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [element])

  return (
    <DialogPortal>
      <DialogOverlay className={dimmed ? "bg-foreground/[0.08] backdrop-blur-[3px]" : undefined} />
      <DialogPrimitive.Popup
        ref={setContentRef}
        data-slot="dialog-content"
        initialFocus={() => contentRef.current}
        className={cn(
          "fixed left-1/2 top-1/2 z-50 flex max-h-[86vh] w-[min(560px,calc(100vw-48px))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden",
          "rounded-mac-window bg-mac-window text-mac-label shadow-mac-window outline-none",
          "dark:shadow-[inset_0_0_0_1px_var(--mac-window-rim),0_18px_54px_rgb(0_0_0/0.57)]",
          "data-open:animate-in data-open:fade-in-0 data-open:zoom-in-[0.98] data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-[0.98]",
          className
        )}
        {...props}
        tabIndex={-1}
      >
        {children}
        {showCloseButton ? (
          <DialogPrimitive.Close
            aria-label="关闭"
            className="absolute right-3 top-3 flex size-6 items-center justify-center rounded-mac-control text-mac-label-secondary transition-colors hover:bg-mac-fill-secondary hover:text-mac-label"
          >
            <X className="size-3.5" />
          </DialogPrimitive.Close>
        ) : null}
      </DialogPrimitive.Popup>
    </DialogPortal>
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="dialog-header" className={cn("flex flex-col gap-1", className)} {...props} />
}

function DialogFooter({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="dialog-footer" className={cn("flex items-center justify-end gap-2", className)} {...props} />
}

function DialogTitle({ className, ...props }: DialogPrimitive.Title.Props) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn("text-mac-title-3 font-semibold", className)}
      {...props}
    />
  )
}

function DialogDescription({ className, ...props }: DialogPrimitive.Description.Props) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn("text-mac-body text-mac-label-secondary", className)}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
}
