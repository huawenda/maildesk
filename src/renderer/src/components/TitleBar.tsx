import { createContext, useCallback, useEffect, useMemo, useState, type ReactNode } from "react"
import { SidebarSimple, Rows, ListDashes, ArrowsClockwise, Warning, Moon, Sun } from "@phosphor-icons/react"
import type { Density } from "@/App"
import type { Account, ThemeName } from "@shared/types"
import { mail } from "@/lib/ipc"
import { isDarkTheme } from "@/lib/theme"
import { cn } from "@/lib/utils"
import { AccountMenu } from "@/components/AccountMenu"
import { Tip } from "@/components/ui/tooltip"
import { TitleBarSearch, type SearchScope } from "@/components/TitleBarSearch"

const CONTROL =
  "flex items-center justify-center text-mac-label-secondary transition-colors duration-[120ms] " +
  "hover:bg-mac-fill-secondary hover:text-mac-label [-webkit-app-region:no-drag] " +
  // Radix 触发器自带 data-state：浮层打开期间保持和 hover 一样的选中态（2026-11-29 用户要求，参考 OpenCode）
  "data-[state=open]:bg-mac-fill-secondary data-[state=open]:text-mac-label " +
  "data-[popup-open]:bg-mac-fill-secondary data-[popup-open]:text-mac-label"

const ICON_BUTTON = cn(CONTROL, "size-7 rounded-mac-control")
const WINDOW_BUTTON = cn(CONTROL, "h-10 w-[46px]")
// 关闭键单独写，不能复用带 hover:bg 的基类，否则两个 hover 背景会按 CSS 顺序打架。
const CLOSE_BUTTON = cn(
  "flex h-10 w-[46px] items-center justify-center text-muted-foreground transition-colors duration-[120ms]",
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

/** 标题栏浮层开合：浮层打开期间整条标题栏退出拖动区，点标题栏才能收起它。
 *  页签的「所有标签页」菜单在 DocumentTabs 里，通过这个 context 复用同一套逻辑。 */
export const TitleBarOverlayContext = createContext<((open: boolean) => void) | null>(null)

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
  /** 搜索目标：附件管理页签用独立关键词，范围下拉只对邮件搜索生效 */
  searchMode?: "mail" | "attachments"
  /** 同步状态页签没有可搜索的内容：整颗搜索胶囊隐藏 */
  hideSearch?: boolean
  attachmentQuery?: string
  onAttachmentQueryChange?: (value: string) => void
  density: Density
  onDensityChange: (density: Density) => void
  /** 界面主题；标题栏窗口三键左侧的深浅切换按钮直接改这一项 */
  theme: ThemeName
  onThemeChange: (theme: ThemeName) => void
  /** 侧栏收起时，把同步/错误状态放到标题栏，避免进度完全不可见 */
  syncing?: boolean
  syncError?: boolean
  syncHint?: ReactNode
  onOpenSyncStatus?: () => void
  /** 文档页签：合并进标题栏时由 App 传入 */
  tabsSlot?: ReactNode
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
  searchMode = "mail",
  hideSearch = false,
  attachmentQuery,
  onAttachmentQueryChange,
  density,
  onDensityChange,
  theme,
  onThemeChange,
  syncing = false,
  syncError = false,
  syncHint,
  onOpenSyncStatus,
  tabsSlot
}: TitleBarProps) {
  const [maximized, setMaximized] = useState(false)
  // 标题栏里任何浮层（☰ 账户、搜索范围）开着时，整条标题栏临时退出拖动区：
  // 拖动区上的按下被系统拿去拖窗口，页面收不到 pointerdown，浮层就点标题栏关不掉（用户实测）。
  const [openLayer, setOpenLayer] = useState<string | null>(null)
  // 这个值会通过 context 分发给 DocumentTabs：必须是稳定引用，否则每次渲染都让消费方重渲染
  const layerOnOpenChange = useCallback(
    (id: string) => (open: boolean) =>
      setOpenLayer((current) => (open ? id : current === id ? null : current)),
    []
  )
  const tabsOverlayChange = useMemo(() => layerOnOpenChange("tabs"), [layerOnOpenChange])

  useEffect(() => mail.app.onMaximizeChange(setMaximized), [])

  return (
    <TitleBarOverlayContext.Provider value={tabsOverlayChange}>
    <div
      className={cn(
        "relative flex h-10 min-w-0 shrink-0 overflow-hidden",
        // 侧栏收起时标题栏下方补一条分隔线（展开态由侧栏与画布的分界自然分开，2026-12-07 用户要求）
        collapsed && "border-b border-border",
        openLayer ? "[-webkit-app-region:no-drag]" : "[-webkit-app-region:drag]"
      )}
    >
      {/* 整条标题栏与侧栏同色：左段跟侧栏宽度、右段补满，两块都用侧栏材质。
          两块都是绝对定位、互不叠加，避免材质二次叠色。 */}
      <div
        aria-hidden
        className={cn(
          "mac-material-sidebar pointer-events-none absolute inset-y-0 left-0 z-0 transition-[width] duration-200 ease-out motion-reduce:transition-none",
          collapsed ? "w-0" : "w-[220px]"
        )}
      />
      <div
        aria-hidden
        className={cn(
          "mac-material-sidebar pointer-events-none absolute inset-y-0 right-0 z-0 transition-[left] duration-200 ease-out motion-reduce:transition-none",
          collapsed ? "left-0" : "left-[220px]"
        )}
      />
      <div className="relative z-10 flex min-w-0 flex-1 items-center gap-1">
        {/* 左侧控件容器：展开侧栏时宽度锁到侧栏宽度，让后面的文档页签与列表左边缘对齐。
            宽度用固定值（展开 216 / 收起 100）而不是 auto，才能和画布 gap 一起做 200ms 过渡，
            否则收起瞬间页签会被硬拽到左边。 */}
        <div
          className={cn(
            "flex shrink-0 items-center gap-1 pl-2 transition-[width] duration-200 ease-out motion-reduce:transition-none",
            collapsed ? "w-[100px]" : "w-[216px]"
          )}
        >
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

        <Tip label={collapsed ? "展开侧栏" : "收起侧栏"}>
          <button
            type="button"
            onClick={onToggleCollapsed}
            onMouseEnter={() => onHoverCollapsed?.(true)}
            onMouseLeave={() => onHoverCollapsed?.(false)}
            aria-label={collapsed ? "展开侧栏" : "收起侧栏"}
            className={ICON_BUTTON}
          >
            <SidebarSimple className="size-4" />
          </button>
        </Tip>

        <Tip label={density === "compact" ? "切换到标准视图" : "切换到紧凑视图"}>
          <button
            type="button"
            onClick={() => onDensityChange(density === "compact" ? "standard" : "compact")}
            aria-label={density === "compact" ? "切换到标准视图" : "切换到紧凑视图"}
            className={ICON_BUTTON}
          >
            {density === "compact" ? <Rows className="size-4" /> : <ListDashes className="size-4" />}
          </button>
        </Tip>
        </div>

        {/* 文档页签占用中间剩余空间；搜索胶囊移到它右侧 */}
        <div className="flex h-full min-w-0 flex-1 items-center overflow-hidden">{tabsSlot}</div>
        {hideSearch ? null : (
          <TitleBarSearch
            query={searchQuery}
            onQueryChange={onSearchQueryChange}
            scope={searchScope}
            onScopeChange={onSearchScopeChange}
            focusToken={searchFocusToken}
            mode={searchMode}
            attachmentQuery={attachmentQuery}
            onAttachmentQueryChange={onAttachmentQueryChange}
            onOpenChange={layerOnOpenChange("search-scope")}
          />
        )}

        {collapsed && (syncing || syncError) ? (
          <Tip label={syncHint ?? (syncError ? "同步出错，点击查看详情" : "正在同步…")}>
            <button
              type="button"
              onClick={onOpenSyncStatus}
              aria-label={syncError ? "同步出错，查看详情" : "正在同步，查看详情"}
              className={ICON_BUTTON}
            >
              {syncError ? (
                <Warning className="size-4 text-destructive" />
              ) : (
                <ArrowsClockwise className="size-4 animate-spin text-primary" />
              )}
            </button>
          </Tip>
        ) : null}

        <Tip label={isDarkTheme(theme) ? "切换到浅色主题" : "切换到深色主题"}>
          <button
            type="button"
            onClick={() => onThemeChange(isDarkTheme(theme) ? "default" : "graphite")}
            aria-label={isDarkTheme(theme) ? "切换到浅色主题" : "切换到深色主题"}
            className={ICON_BUTTON}
          >
            {isDarkTheme(theme) ? <Sun className="size-4" /> : <Moon className="size-4" />}
          </button>
        </Tip>

        <div className="mx-1 h-4 w-px bg-mac-separator" />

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
    </TitleBarOverlayContext.Provider>
  )
}
