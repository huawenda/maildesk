"use client"

import * as React from "react"
import { ScrollArea as ScrollAreaPrimitive } from "@base-ui/react/scroll-area"

import { cn } from "@/lib/utils"

// A scrolling region with macOS overlay scrollers: thin and hidden until
// you scroll, wider with a track while the pointer is on them.
function ScrollArea({
  className,
  viewportClassName,
  viewportRef,
  viewportProps,
  horizontal = false,
  children,
  ...props
}: ScrollAreaPrimitive.Root.Props & {
  viewportClassName?: string
  viewportRef?: React.Ref<HTMLDivElement>
  viewportProps?: Omit<React.ComponentPropsWithoutRef<"div">, "children" | "className" | "ref"> &
    Record<`data-${string}`, string | undefined>
  /** 需要横向滚动时传 true，默认只渲染竖条 */
  horizontal?: boolean
}) {
  const [viewportEl, setViewportEl] = React.useState<HTMLDivElement | null>(null)
  const handleViewportRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      setViewportEl(node)
      if (typeof viewportRef === "function") viewportRef(node)
      else if (viewportRef) {
        ;(viewportRef as React.RefObject<HTMLDivElement | null>).current = node
      }
    },
    [viewportRef]
  )

  // Base UI 只监听 viewport 自身的 resize 与 scroll 来重算「是否需要滚动条」；
  // 切换文件夹 / 列表变短这类「容器尺寸没变、内容高度变了」的情况不会触发它，
  // 滚动条会停在旧的溢出状态一直显示（2026-12-15 用户反馈）。
  // 这里观察 viewport 的直接子元素尺寸与子节点增删，在溢出状态变化时补发一次内部 scroll
  // 让 Base UI 重新计算 hiddenState 与 thumb；并发的程序化滚动监听用 isTrusted 排除合成事件。
  React.useEffect(() => {
    if (!viewportEl) return
    let frame = 0
    let lastVertical = viewportEl.scrollHeight > viewportEl.clientHeight
    let lastHorizontal = viewportEl.scrollWidth > viewportEl.clientWidth
    const measure = () => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        const vertical = viewportEl.scrollHeight > viewportEl.clientHeight
        const horiz = viewportEl.scrollWidth > viewportEl.clientWidth
        if (vertical === lastVertical && horiz === lastHorizontal) return
        lastVertical = vertical
        lastHorizontal = horiz
        viewportEl.dispatchEvent(new Event("scroll"))
      })
    }
    const resizeObserver = new ResizeObserver(measure)
    resizeObserver.observe(viewportEl)
    const observed = new Set<Element>()
    const observeChildren = () => {
      for (const child of Array.from(viewportEl.children)) {
        if (observed.has(child)) continue
        observed.add(child)
        resizeObserver.observe(child)
      }
    }
    observeChildren()
    const mutationObserver = new MutationObserver(() => {
      observeChildren()
      measure()
    })
    mutationObserver.observe(viewportEl, { childList: true })
    return () => {
      if (frame) cancelAnimationFrame(frame)
      resizeObserver.disconnect()
      mutationObserver.disconnect()
    }
  }, [viewportEl])

  return (
    <ScrollAreaPrimitive.Root data-slot="scroll-area" className={cn("relative overflow-hidden", className)} {...props}>
      <ScrollAreaPrimitive.Viewport
        ref={handleViewportRef}
        {...viewportProps}
        data-slot="scroll-area-viewport"
        className={cn(
          "size-full max-h-[inherit] rounded-[inherit] outline-none focus-visible:mac-focus-ring",
          viewportClassName
        )}
      >
        {children}
      </ScrollAreaPrimitive.Viewport>
      <ScrollBar />
      {horizontal ? <ScrollBar orientation="horizontal" /> : null}
      <ScrollAreaPrimitive.Corner />
    </ScrollAreaPrimitive.Root>
  )
}

function ScrollBar({ className, orientation = "vertical", ...props }: ScrollAreaPrimitive.Scrollbar.Props) {
  return (
    <ScrollAreaPrimitive.Scrollbar
      data-slot="scroll-area-scrollbar"
      orientation={orientation}
      className={cn(
        "z-10 group/scrollbar flex touch-none p-[2px] opacity-0 transition-[opacity,background-color,width,height] duration-300 select-none data-hovering:opacity-100 data-scrolling:opacity-100 data-scrolling:duration-0",
        "data-[orientation=vertical]:w-[11px] data-[orientation=horizontal]:h-[11px] data-[orientation=horizontal]:flex-col",
        "hover:bg-black/4 hover:data-[orientation=vertical]:w-[15px] hover:data-[orientation=horizontal]:h-[15px] dark:hover:bg-white/6",
        className
      )}
      {...props}
    >
      <ScrollAreaPrimitive.Thumb
        data-slot="scroll-area-thumb"
        className="relative flex-1 rounded-full bg-black/40 transition-colors group-hover/scrollbar:bg-black/55 dark:bg-white/40 dark:group-hover/scrollbar:bg-white/55"
      />
    </ScrollAreaPrimitive.Scrollbar>
  )
}

export { ScrollArea, ScrollBar }
