import { useEffect, useRef } from "react"
import { EnvelopeSimple, Folder, Paperclip, X } from "@phosphor-icons/react"
import { cn } from "@/lib/utils"
import { Tip } from "@/components/ui/tooltip"

export interface DocTab {
  id: string
  label: string
  /** 悬停提示（邮件 tab 用完整主题） */
  title: string
  closable: boolean
  /** 文件夹页签用文件夹图标、邮件页签用信封图标、附件管理用回形针 */
  kind: "folder" | "mail" | "attachments"
}

/**
 * 画布顶部的文档标签栏（2026-11-27）：第一个页签固定是当前文件夹，双击列表里的邮件
 * 会追加一个邮件页签；切到邮件页签时列表隐藏、正文独占整块画布。
 *
 * 样式：未选中的页签是有底的浅灰 chip（不再是一段裸文字），选中项是白色卡片 +
 * 1px 描边 + 极轻投影，从 chip 里「浮」出来。标签栏整条铺一层淡底。
 *
 * 页签多了要能横向滚：滚动条**完全隐藏、不占高度**（`scrollbar-overlay`），
 * 靠「竖向滚轮 → 横向滚动」+ 激活页签自动滚进可视区来导航。
 */
export function DocumentTabs({
  tabs,
  active,
  onActivate,
  onClose,
  className
}: {
  tabs: DocTab[]
  active: string
  onActivate: (id: string) => void
  onClose: (id: string) => void
  className?: string
}) {
  const stripRef = useRef<HTMLDivElement>(null)
  const activeRef = useRef<HTMLDivElement>(null)

  // 竖向滚轮 → 横向滚动。必须用原生监听 + passive:false，否则 preventDefault 无效
  useEffect(() => {
    const element = stripRef.current
    if (!element) return
    const onWheel = (event: WheelEvent) => {
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return
      element.scrollLeft += event.deltaY
      event.preventDefault()
    }
    element.addEventListener("wheel", onWheel, { passive: false })
    return () => element.removeEventListener("wheel", onWheel)
  }, [])

  // 激活的页签始终滚进可视区（页签多到手点不到的时候尤其重要）
  useEffect(() => {
    activeRef.current?.scrollIntoView({ inline: "nearest", block: "nearest" })
    // 键盘左右切换后，把焦点交给新的活动页签
    if (stripRef.current?.contains(document.activeElement)) {
      activeRef.current?.querySelector<HTMLButtonElement>('[role="tab"]')?.focus()
    }
  }, [active])

  const activateRelative = (offset: number) => {
    const index = tabs.findIndex((tab) => tab.id === active)
    if (index < 0 || tabs.length === 0) return
    const next = tabs[(index + offset + tabs.length) % tabs.length]
    onActivate(next.id)
  }

  return (
    <>
      <div
        ref={stripRef}
        role="tablist"
        aria-label="文档标签页"
        onKeyDown={(event) => {
          if (event.key === "ArrowRight") {
            event.preventDefault()
            activateRelative(1)
          } else if (event.key === "ArrowLeft") {
            event.preventDefault()
            activateRelative(-1)
          } else if (event.key === "Home") {
            event.preventDefault()
            if (tabs[0]) onActivate(tabs[0].id)
          } else if (event.key === "End") {
            event.preventDefault()
            if (tabs.length > 0) onActivate(tabs[tabs.length - 1].id)
          }
        }}
        className={cn("scrollbar-overlay flex h-11 shrink-0 items-center gap-1.5 overflow-x-auto px-2", className)}
      >
        {tabs.map((tab) => {
          const isActive = tab.id === active
          const Icon = tab.kind === "folder" ? Folder : tab.kind === "attachments" ? Paperclip : EnvelopeSimple
          return (
            <div
              key={tab.id}
              ref={isActive ? activeRef : undefined}
              role="presentation"
              className={cn(
                "group relative flex h-7 w-[200px] shrink-0 items-center rounded-mac-item transition-colors [-webkit-app-region:no-drag]",
                isActive
                  ? // 描边用内描边：页签条是 overflow-x-auto，外描边会被裁掉，第一个页签的左框线就没了
                    "bg-mac-content shadow-[inset_0_0_0_0.5px_var(--mac-border),0_2px_8px_rgb(0_0_0/0.08)]"
                  : "bg-mac-fill-quaternary hover:bg-mac-fill-tertiary"
              )}
            >
              <button
                type="button"
                role="tab"
                aria-selected={isActive}
                tabIndex={isActive ? 0 : -1}
                title={tab.title}
                onClick={() => onActivate(tab.id)}
                // 中键关闭：和浏览器习惯一致（第一个页签不可关）
                onAuxClick={(event) => {
                  if (tab.closable && event.button === 1) {
                    event.preventDefault()
                    onClose(tab.id)
                  }
                }}
                className={cn(
                  "flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-mac-item pl-2 text-left text-[12.5px] transition-colors",
                  tab.closable ? "pr-1" : "pr-2",
                  isActive ? "font-semibold text-mac-label" : "text-mac-label-secondary hover:text-mac-label"
                )}
              >
                <Icon
                  className={cn("size-3.5 shrink-0", isActive ? "text-mac-accent" : "text-mac-label-secondary")}
                />
                <span className="truncate">{tab.label}</span>
              </button>
              {tab.closable ? (
                <Tip label="关闭标签页">
                  <button
                    type="button"
                    aria-label="关闭标签页"
                    tabIndex={isActive ? 0 : -1}
                    onClick={() => onClose(tab.id)}
                    className={cn(
                      "mr-1 flex size-5 shrink-0 items-center justify-center rounded text-mac-label-secondary transition-opacity hover:bg-mac-fill-secondary hover:text-mac-label",
                      isActive ? "opacity-100" : "opacity-0 group-hover:opacity-100"
                    )}
                  >
                    <X className="size-3" />
                  </button>
                </Tip>
              ) : null}
            </div>
          )
        })}
      </div>
    </>
  )
}
