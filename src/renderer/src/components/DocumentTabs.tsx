import { Fragment, useContext, useEffect, useRef, useState } from "react"
import { CaretDown, Check, EnvelopeSimple, Folder, Paperclip, Pulse, X, XSquare } from "@phosphor-icons/react"
import { cn } from "@/lib/utils"
import { Tip } from "@/components/ui/tooltip"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { TitleBarOverlayContext } from "@/components/TitleBar"

export interface DocTab {
  id: string
  label: string
  /** 悬停提示（邮件 tab 用完整主题） */
  title: string
  closable: boolean
  /** 文件夹页签用文件夹图标、邮件页签用信封图标、附件管理用回形针 */
  kind: "folder" | "mail" | "attachments" | "sync"
}

/** 页签默认宽度 / 间距 / 等比收窄的下限（图标 + 一小段文字）/ 关闭键不再单独占位 */
const TAB_WIDTH = 200
const TAB_GAP = 6
const TAB_MIN = 72
/** 页签条的左右内边距（px-2 × 2） */
const STRIP_PADDING = 16

function tabIcon(kind: DocTab["kind"]) {
  if (kind === "folder") return Folder
  if (kind === "attachments") return Paperclip
  if (kind === "sync") return Pulse
  return EnvelopeSimple
}

/**
 * 画布顶部的文档标签栏（2026-11-27）：第一个页签固定是当前文件夹，双击列表里的邮件
 * 会追加一个邮件页签；切到邮件页签时列表隐藏、正文独占整块画布。
 *
 * 样式：未选中的页签是有底的浅灰 chip（不再是一段裸文字），选中项是白色卡片 +
 * 1px 描边 + 极轻投影，从 chip 里「浮」出来。标签栏整条铺一层淡底。
 *
 * 页签过多时（2026-12-07 用户要求）所有页签等比收窄，下限 72px；
 * 关闭键不再单独占位——鼠标悬停时左侧图标换成 ×，点它就是关闭。
 * 右侧常驻一个 chevron 按钮，弹出全部页签列表。
 */
export function DocumentTabs({
  tabs,
  active,
  onActivate,
  onClose,
  onCloseAll,
  className
}: {
  tabs: DocTab[]
  active: string
  onActivate: (id: string) => void
  onClose: (id: string) => void
  /** 关闭全部页签，只留文件夹页签 */
  onCloseAll: () => void
  className?: string
}) {
  const stripRef = useRef<HTMLDivElement>(null)
  const activeRef = useRef<HTMLDivElement>(null)
  const [stripWidth, setStripWidth] = useState(0)
  // 页签列表浮层打开期间，标题栏退出拖动区（否则点标题栏收不起浮层）
  const onOverlayOpenChange = useContext(TitleBarOverlayContext)

  // 页签条的实际宽度：据此把所有页签等比收窄
  useEffect(() => {
    const element = stripRef.current
    if (!element) return
    const update = () =>
      setStripWidth((current) => (current === element.clientWidth ? current : element.clientWidth))
    update()
    const observer = new ResizeObserver(update)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  // 不为用户提供滚动：页签条是 overflow-hidden，激活的页签由这里命令式滚进可视区
  // （overflow:hidden 仍可程序化滚动），保证从「所有标签页」里切过去的页签一定看得见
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

  const available = Math.max(0, stripWidth - STRIP_PADDING)
  const tabWidth =
    stripWidth === 0 || tabs.length === 0
      ? TAB_WIDTH
      : Math.max(
          TAB_MIN,
          Math.min(TAB_WIDTH, (available - TAB_GAP * (tabs.length - 1)) / tabs.length)
        )

  return (
    <div className="flex h-full min-w-0 flex-1 items-center gap-1">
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
        className={cn(
          "flex h-11 min-w-0 flex-1 items-center gap-1.5 overflow-hidden px-2",
          className
        )}
      >
        {tabs.map((tab) => {
          const isActive = tab.id === active
          const Icon = tabIcon(tab.kind)
          return (
            <div
              key={tab.id}
              ref={isActive ? activeRef : undefined}
              role="presentation"
              style={{ width: tabWidth }}
              className={cn(
                "group relative flex h-7 shrink-0 items-center rounded-mac-item transition-colors [-webkit-app-region:no-drag]",
                isActive
                  ? // 描边用内描边：页签条是 overflow-x-auto，外描边会被裁掉，第一个页签的左框线就没了
                    "bg-mac-content shadow-[inset_0_0_0_0.5px_var(--mac-border),0_2px_8px_rgb(0_0_0/0.08)]"
                  : // 未选中 chip 用 8% 黑（macOS 分段页签的暗一档），标题栏换成 macOS 蓝灰后 3% 几乎看不出来（2026-12-07）；
                    // 深色下 3% 白本来就够用，2026-12-07 随之提到 8% 又被要求退回，这里单独压回 quaternary / tertiary
                    "bg-mac-fill-secondary hover:bg-mac-fill-primary dark:bg-mac-fill-quaternary dark:hover:bg-mac-fill-tertiary"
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
                  "flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-mac-item pl-2 pr-2 text-left text-mac-callout transition-colors",
                  isActive ? "font-semibold text-mac-label" : "text-mac-label-secondary hover:text-mac-label"
                )}
              >
                <Icon
                  className={cn(
                    "size-3.5 shrink-0 transition-opacity",
                    isActive ? "text-mac-accent" : "text-mac-label-secondary",
                    // 悬停时图标让位给关闭 ×，避免两个图形叠在一起
                    tab.closable && "group-hover:opacity-0"
                  )}
                />
                <span className="truncate">{tab.label}</span>
              </button>
              {/* 关闭键不单独占位：盖在左侧图标上，悬停才出现 */}
              {tab.closable ? (
                <Tip label="关闭标签页">
                  <button
                    type="button"
                    aria-label="关闭标签页"
                    tabIndex={-1}
                    onClick={(event) => {
                      event.stopPropagation()
                      onClose(tab.id)
                    }}
                    className="absolute left-2 top-1/2 flex size-3.5 -translate-y-1/2 items-center justify-center rounded-sm text-mac-label-secondary opacity-0 transition-opacity hover:text-mac-label group-hover:opacity-100"
                  >
                    <X className="size-3" />
                  </button>
                </Tip>
              ) : null}
            </div>
          )
        })}
      </div>

      {/* 右侧常驻：全部页签列表（页签收窄到只显示图标后，靠它找到具体是哪一封） */}
      <DropdownMenu onOpenChange={(open) => onOverlayOpenChange?.(open)}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label="所有标签页"
            className="flex size-6 shrink-0 items-center justify-center rounded-mac-control text-mac-label-secondary transition-colors [-webkit-app-region:no-drag] hover:bg-mac-fill-secondary hover:text-mac-label data-[popup-open]:bg-mac-fill-secondary data-[popup-open]:text-mac-label"
          >
            <CaretDown className="size-3.5" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" sideOffset={6} className="max-h-[min(420px,calc(100vh-120px))] w-64">
          {tabs.map((tab, index) => {
            const Icon = tabIcon(tab.kind)
            const isActive = tab.id === active
            // 系统页签（文件夹 / 附件管理 / 同步状态）与邮件页签之间加一道分隔线
            const dividerBefore =
              index > 0 && tab.kind === "mail" && tabs[index - 1]?.kind !== "mail"
            return (
              <Fragment key={tab.id}>
                {dividerBefore ? <DropdownMenuSeparator /> : null}
                <DropdownMenuItem
                  onSelect={() => onActivate(tab.id)}
                  className={cn("gap-2", isActive && "text-mac-label")}
                >
                  <Icon className="size-3.5 shrink-0" />
                  <span className="min-w-0 flex-1 truncate">{tab.label}</span>
                  {isActive ? <Check className="size-3 shrink-0 text-mac-accent" /> : null}
                </DropdownMenuItem>
              </Fragment>
            )
          })}
          {/* 只剩文件夹页签时整行隐藏（含分隔线） */}
          {tabs.some((tab) => tab.closable) ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={onCloseAll} className="gap-2">
                <XSquare className="size-3.5 shrink-0" />
                <span className="flex-1">全部关闭</span>
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
