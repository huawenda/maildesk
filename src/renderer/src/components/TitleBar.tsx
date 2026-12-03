import { useEffect, useState } from "react"
import { SidebarSimple, Rows, ArrowsClockwise, Warning, Moon, Sun } from "@phosphor-icons/react"
import type { Density } from "@/App"
import type { Account, ThemeName } from "@shared/types"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu"
import { mail } from "@/lib/ipc"
import { cn } from "@/lib/utils"
import { AccountMenu } from "@/components/AccountMenu"
import { DownloadsPopover } from "@/components/DownloadsPopover"
import { TitleBarSearch, type SearchScope } from "@/components/TitleBarSearch"

const densityOptions: { id: Density; label: string }[] = [
  { id: "compact", label: "紧凑" },
  { id: "standard", label: "标准" }
]

const CONTROL =
  "flex items-center justify-center text-muted-foreground transition-colors duration-[120ms] " +
  "hover:bg-foreground/10 hover:text-foreground [-webkit-app-region:no-drag] " +
  // Radix 触发器自带 data-state：浮层打开期间保持和 hover 一样的选中态（2026-11-29 用户要求，参考 OpenCode）
  "data-[state=open]:bg-foreground/10 data-[state=open]:text-foreground"

const ICON_BUTTON = cn(CONTROL, "size-7 rounded-md")
const WINDOW_BUTTON = cn(CONTROL, "h-9 w-[46px]")
// 关闭键单独写，不能复用带 hover:bg 的基类，否则两个 hover 背景会按 CSS 顺序打架。
const CLOSE_BUTTON = cn(
  "flex h-9 w-[46px] items-center justify-center text-muted-foreground transition-colors duration-[120ms]",
  "hover:bg-close-hover hover:text-white [-webkit-app-region:no-drag]"
)

/** 10×10 的手绘图标，比图标库的 24 网格缩放后更接近 Windows 原生观感。 */
function MinimizeGlyph() {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1">
      <path d="M1 5h8" />
    </svg>
  )
}

function MaximizeGlyph({ maximized }: { maximized: boolean }) {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1">
      {maximized ? (
        <>
          <rect x="0.5" y="3.5" width="6" height="6" />
          <path d="M3 3.5V0.5h6.5V7H9" />
        </>
      ) : (
        <rect x="1" y="1" width="8" height="8" />
      )}
    </svg>
  )
}

function CloseGlyph() {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1">
      <path d="M1 1l8 8M9 1l-8 8" />
    </svg>
  )
}

interface TitleBarProps {
  accounts: Account[]
  activeAccountId: string | null
  onSelectAccount: (id: string) => void
  onAddAccount: () => void
  onEditAccount: (id: string) => void
  onDeleteAccount: (id: string) => void
  onManageMailbox?: () => void
  onOpenArchive?: () => void
  onOpenSettings?: () => void
  collapsed: boolean
  onToggleCollapsed: () => void
  /** 鼠标移入/移出折叠按钮：收起状态下据此临时弹出侧栏抽屉（传 true/false） */
  onHoverCollapsed?: (hovering: boolean) => void
  searchQuery: string
  onSearchQueryChange: (value: string) => void
  searchScope: SearchScope
  onSearchScopeChange: (scope: SearchScope) => void
  searchFocusToken: number
  density: Density
  onDensityChange: (density: Density) => void
  /** 界面主题；标题栏下载键右侧的深浅切换按钮直接改这一项 */
  theme: ThemeName
  onThemeChange: (theme: ThemeName) => void
  /** 侧栏收起时，把同步/错误状态放到标题栏，避免进度完全不可见 */
  syncing?: boolean
  syncError?: boolean
  syncHint?: string
  onOpenSyncStatus?: () => void
}

export function TitleBar({
  accounts,
  activeAccountId,
  onSelectAccount,
  onAddAccount,
  onEditAccount,
  onDeleteAccount,
  onManageMailbox,
  onOpenArchive,
  onOpenSettings,
  collapsed,
  onToggleCollapsed,
  onHoverCollapsed,
  searchQuery,
  onSearchQueryChange,
  searchScope,
  onSearchScopeChange,
  searchFocusToken,
  density,
  onDensityChange,
  theme,
  onThemeChange,
  syncing = false,
  syncError = false,
  syncHint,
  onOpenSyncStatus
}: TitleBarProps) {
  const [maximized, setMaximized] = useState(false)
  // 标题栏里任何浮层（☰ 账户、搜索范围、视图、下载）开着时，整条标题栏临时退出拖动区：
  // 拖动区上的按下被系统拿去拖窗口，页面收不到 pointerdown，浮层就点标题栏关不掉（用户实测）。
  const [openLayer, setOpenLayer] = useState<string | null>(null)
  const layerOnOpenChange = (id: string) => (open: boolean) =>
    setOpenLayer((current) => (open ? id : current === id ? null : current))

  useEffect(() => mail.app.onMaximizeChange(setMaximized), [])

  return (
    <div
      className={cn(
        "relative flex h-9 shrink-0",
        openLayer ? "[-webkit-app-region:no-drag]" : "[-webkit-app-region:drag]"
      )}
    >
      <div className="flex flex-1 items-center gap-1 bg-background pl-2">
        {/* 左上角照 OpenCode：☰ 菜单（账户切换与账户管理都收在里面）+ 侧栏开关 */}
        <AccountMenu
          accounts={accounts}
          activeAccountId={activeAccountId}
          onSelect={onSelectAccount}
          onAdd={onAddAccount}
          onEdit={onEditAccount}
          onDelete={onDeleteAccount}
          onManageMailbox={onManageMailbox}
          onOpenArchive={onOpenArchive}
          onOpenSettings={onOpenSettings}
          triggerClassName={ICON_BUTTON}
          onOpenChange={layerOnOpenChange("accounts")}
        />

        <button
          type="button"
          onClick={onToggleCollapsed}
          onMouseEnter={() => onHoverCollapsed?.(true)}
          onMouseLeave={() => onHoverCollapsed?.(false)}
          title={collapsed ? "展开侧栏" : "收起侧栏"}
          aria-label={collapsed ? "展开侧栏" : "收起侧栏"}
          className={ICON_BUTTON}
        >
          <SidebarSimple className="size-4" />
        </button>

        <DropdownMenu open={openLayer === "density"} onOpenChange={layerOnOpenChange("density")}>
          <DropdownMenuTrigger asChild>
            <button type="button" title="列表视图" aria-label="列表视图" className={ICON_BUTTON}>
              <Rows className="size-4" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-36">
            <DropdownMenuLabel className="px-3 pt-1 pb-2 text-[12.5px] font-semibold">视图</DropdownMenuLabel>
            <DropdownMenuSeparator className="-mx-1 mt-0 mb-2" />
            <DropdownMenuRadioGroup value={density} onValueChange={(value) => onDensityChange(value as Density)}>
              {densityOptions.map((option) => (
                <DropdownMenuRadioItem key={option.id} value={option.id} className="text-[13px]">
                  {option.label}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>

        {/* 中间常驻搜索胶囊：相对整条标题栏居中（不是相对剩余空间），其余空间仍是拖动区 */}
        <div className="h-full flex-1" />
        <TitleBarSearch
          query={searchQuery}
          onQueryChange={onSearchQueryChange}
          scope={searchScope}
          onScopeChange={onSearchScopeChange}
          focusToken={searchFocusToken}
          onOpenChange={layerOnOpenChange("search-scope")}
        />

        {collapsed && (syncing || syncError) ? (
          <button
            type="button"
            onClick={onOpenSyncStatus}
            title={syncHint ?? (syncError ? "同步出错，点击查看详情" : "正在同步…")}
            aria-label={syncError ? "同步出错，查看详情" : "正在同步，查看详情"}
            className={ICON_BUTTON}
          >
            {syncError ? (
              <Warning className="size-4 text-destructive" />
            ) : (
              <ArrowsClockwise className="size-4 animate-spin text-primary" />
            )}
          </button>
        ) : null}

        <DownloadsPopover triggerClassName={ICON_BUTTON} onOpenChange={layerOnOpenChange("downloads")} />

        <button
          type="button"
          onClick={() => onThemeChange(theme === "graphite" ? "default" : "graphite")}
          title={theme === "graphite" ? "切换到浅色主题" : "切换到深色主题"}
          aria-label={theme === "graphite" ? "切换到浅色主题" : "切换到深色主题"}
          className={ICON_BUTTON}
        >
          {theme === "graphite" ? <Sun className="size-4" /> : <Moon className="size-4" />}
        </button>

        <div className="mx-1 h-4 w-px bg-border" />

        <button
          type="button"
          aria-label="最小化"
          className={WINDOW_BUTTON}
          onClick={() => void mail.app.minimizeWindow()}
        >
          <MinimizeGlyph />
        </button>
        <button
          type="button"
          aria-label={maximized ? "向下还原" : "最大化"}
          className={WINDOW_BUTTON}
          onClick={() => void mail.app.toggleMaximizeWindow()}
        >
          <MaximizeGlyph maximized={maximized} />
        </button>
        <button
          type="button"
          aria-label="关闭"
          className={CLOSE_BUTTON}
          onClick={() => void mail.app.closeWindow()}
        >
          <CloseGlyph />
        </button>
      </div>
    </div>
  )
}
