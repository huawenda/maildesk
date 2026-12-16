import { Fragment, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react"
import { Pulse, Archive, Broom, CaretDown, CaretRight, ClockCounterClockwise, EnvelopeOpen, EnvelopeSimple, HardDrives, Hash, NotePencil, Folder, Folders, PencilSimple, Tray, ArrowsClockwise, Paperclip, PaperPlaneTilt, Plus, Gear, ShieldWarning, Trash } from "@phosphor-icons/react"
import { ScrollArea } from "@/components/ui/scroll-area"
import type { Folder as FolderRow } from "@shared/types"
import type { NavFolder } from "@/lib/live"
import { labels } from "@/lib/mock"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger
} from "@/components/ui/context-menu"
import { readStored, store } from "@/lib/preferences"
import { cn } from "@/lib/utils"
import { Tip } from "@/components/ui/tooltip"

const folderIcons = {
  inbox: Tray,
  archive: Archive,
  junk: ShieldWarning,
  trash: Trash,
  sent: PaperPlaneTilt,
  drafts: NotePencil,
  folder: Folder
} as const

interface SidebarProps {
  onOpenSettings: () => void
  folders: NavFolder[]
  /** 当前账户邮箱：显示在文件夹分组标题上（侧栏一次只展示一个账户） */
  accountEmail?: string | null
  folderId: string
  activeLabel: string | null
  unreadOf: (id: string) => number
  totalOf: (id: string) => number
  /** 角标口径：每个文件夹可单独设置（未读数 / 邮件总数），没有记录时按未读数 */
  countModeOf: (id: string) => "unread" | "total"
  /** 右键「角标显示」：保存某个文件夹的口径 */
  onSetCountMode: (id: string, mode: "unread" | "total") => void
  onSelectFolder: (id: string) => void
  onSelectLabel: (label: string) => void
  /** 打开「选择要显示的文件夹」弹窗 */
  onManageFolders: () => void
  /** 文件夹右键：全部标为已读 */
  onMarkAllRead: (folderId: string) => void
  /** 文件夹右键：清空文件夹（普通文件夹；已删除仍走 onEmptyTrash） */
  onEmptyFolder: (folderId: string) => void
  /** 自建文件夹拖拽排序：按新顺序的 id 数组写库 */
  onReorderFolders: (ids: string[]) => void
  /** 账户标题右键：打开邮箱管理 */
  onManageMailbox: () => void
  /** 账户标题右键：打开自动存档设置 */
  onOpenArchive: () => void
  /** 附件管理页签是否激活 + 打开入口 */
  attachmentsActive: boolean
  onOpenAttachments: () => void
  /** MailDesk 本地账户的文件夹（当前账户的归档文件夹 / 自建 / 已删除） */
  localFolders: FolderRow[]
  /** 新建本地文件夹 */
  onCreateLocalFolder: () => void
  /** 本地文件夹右键：重命名 / 删除（账户归档文件夹、已删除不能） */
  onRenameLocalFolder: (folder: FolderRow) => void
  onDeleteLocalFolder: (folder: FolderRow) => void
  /** 本地「已删除」右键：清空已删除 */
  onEmptyLocalTrash?: (folderId: string) => void
  showLabels: boolean
  syncing: boolean
  /** 同步状态文案：由 SyncStatusLabel 组件自己走时，所以传的是节点而不是字符串 */
  syncLabel: ReactNode
  /** 同步处于 error：侧栏那行用危险色，且 title 给完整错误 */
  syncFailed?: boolean
  onSync: () => void
  /** 打开「同步状态」详情面板 */
  onOpenSyncStatus: () => void
  /** 「已删除」文件夹：右键「清空已删除邮件」 */
  trashFolderId?: string
  trashCount?: number
  onEmptyTrash?: () => void
}

export function Sidebar({
  onOpenSettings,
  folders,
  accountEmail,
  folderId,
  activeLabel,
  unreadOf,
  totalOf,
  countModeOf,
  onSetCountMode,
  onSelectFolder,
  onSelectLabel,
  onManageFolders,
  onMarkAllRead,
  onEmptyFolder,
  onReorderFolders,
  onManageMailbox,
  onOpenArchive,
  attachmentsActive,
  onOpenAttachments,
  localFolders,
  onCreateLocalFolder,
  onRenameLocalFolder,
  onDeleteLocalFolder,
  onEmptyLocalTrash,
  showLabels,
  syncing,
  syncLabel,
  syncFailed = false,
  onSync,
  onOpenSyncStatus,
  trashFolderId,
  trashCount,
  onEmptyTrash
}: SidebarProps) {
  // 容器目录默认展开，点右侧箭头（或整行）收起子项
  const navRef = useRef<HTMLDivElement>(null)
  const [collapsedGroups, setCollapsedGroups] = useState<string[]>([])
  const [localExpanded, setLocalExpanded] = useState(true)
  const toggleGroup = (id: string) =>
    setCollapsedGroups((current) => (current.includes(id) ? current.filter((item) => item !== id) : [...current, id]))

  // 账户标题充当整组文件夹的开关：收起后 nav 整块隐藏，只留标题行（2026-12-02 用户要求）
  const [accountExpanded, setAccountExpanded] = useState<boolean>(
    () => !readStored("maildesk.accountCollapsed", false)
  )
  const toggleAccount = () =>
    setAccountExpanded((current) => {
      const next = !current
      store("maildesk.accountCollapsed", !next)
      return next
    })

  const hidden = new Set<string>()
  for (const folder of folders) {
    if (folder.parentId && (collapsedGroups.includes(folder.parentId) || hidden.has(folder.parentId))) {
      hidden.add(folder.id)
    }
  }

  // 默认（系统）文件夹与自建文件夹之间不再画分割线（2026-12-02 用户要求）：只靠「其他文件夹」分组标题区分

  /** 角标样式按口径区分：未读数 = 纯数字；邮件总数 = 浅底圆角 chip（2026-12-07 用户要求） */
  const countClass = (id: string, active: boolean) =>
    cn(
      "ml-auto tabular-nums",
      countModeOf(id) === "total"
        ? cn(
            "rounded-[4px] px-1 text-mac-subheadline leading-[15px]",
            active ? "bg-foreground/10 text-mac-label" : "bg-foreground/[0.06] text-mac-label-secondary"
          )
        : cn("text-mac-subheadline", active ? "text-mac-label" : "text-mac-label-secondary")
    )

  /** 文件夹右键的「角标显示」子菜单：每个文件夹单独决定显示未读数还是邮件总数 */  const countMenu = (id: string) => (
    <ContextMenuSub>
      <ContextMenuSubTrigger>
        <Hash className="size-3.5 text-mac-label-secondary" />
        角标显示
      </ContextMenuSubTrigger>
      <ContextMenuSubContent className="w-36">
        <ContextMenuRadioGroup
          value={countModeOf(id)}
          onValueChange={(value) => onSetCountMode(id, value as "unread" | "total")}
        >
          <ContextMenuRadioItem value="unread">未读数</ContextMenuRadioItem>
          <ContextMenuRadioItem value="total">邮件总数</ContextMenuRadioItem>
        </ContextMenuRadioGroup>
      </ContextMenuSubContent>
    </ContextMenuSub>
  )

  // —— 自建文件夹拖拽排序（2026-12-07 用户要求）——
  // 只允许同一父级下的自建文件夹互换顺序；拖动时被拖项跟随指针，其余项按目标位置让位，
  // 松手后一次性提交新顺序（写库后由 App 刷新文件夹，排序立即落位）。
  const DRAG_SLOT = 29 // 行高 h-7(28) + gap-px(1)
  type DragState = {
    ids: string[]
    parentId: string | null
    id: string
    index: number
    target: number
    dy: number
    startY: number
    active: boolean
    /** 松手后的过渡态：保持最终位移，等 folders 真正换成新顺序再清掉，
     *  否则会先弹回原位、等 IPC 回来再跳到新位置（用户反馈的“跑回去再弹跳”）。 */
    settling?: boolean
    nextIds?: string[]
  }
  const dragRef = useRef<DragState | null>(null)
  const settleTimer = useRef<number | null>(null)
  const suppressClick = useRef(false)
  const [drag, setDrag] = useState<DragState | null>(null)

  const dragBegin = (event: ReactPointerEvent<HTMLButtonElement>, item: NavFolder) => {
    if (event.button !== 0 || dragRef.current?.settling) return
    suppressClick.current = false
    const siblings = folders
      .filter((other) => other.parentId === item.parentId && other.selectable && other.icon === "folder")
      .map((other) => other.id)
    const index = siblings.indexOf(item.id)
    if (index < 0 || siblings.length < 2) return
    const next: DragState = {
      ids: siblings,
      parentId: item.parentId,
      id: item.id,
      index,
      target: index,
      dy: 0,
      startY: event.clientY,
      active: false
    }
    dragRef.current = next
    event.currentTarget.setPointerCapture(event.pointerId)
    setDrag(next)
  }

  const dragMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const current = dragRef.current
    if (!current || current.settling) return
    const dy = event.clientY - current.startY
    const active = current.active || Math.abs(dy) > 4
    const target = Math.max(0, Math.min(current.ids.length - 1, current.index + Math.round(dy / DRAG_SLOT)))
    const next = { ...current, dy, active, target }
    dragRef.current = next
    setDrag(next)
  }

  const dragEnd = () => {
    const current = dragRef.current
    if (!current || current.settling) return
    // 只有真的拖动过才吃掉这次 click（click 在 pointerup 之后派生）；普通点击必须继续走选中
    if (!current.active) {
      dragRef.current = null
      setDrag(null)
      return
    }
    suppressClick.current = true
    if (current.target === current.index) {
      dragRef.current = null
      setDrag(null)
      return
    }
    const nextIds = [...current.ids]
    const [moved] = nextIds.splice(current.index, 1)
    nextIds.splice(current.target, 0, moved)
    // 先从指针位置滑进目标槽位，等 folders 换成新顺序后再一次性清掉位移（无闪跳）
    const settled: DragState = {
      ...current,
      dy: (current.target - current.index) * DRAG_SLOT,
      settling: true,
      nextIds
    }
    dragRef.current = settled
    setDrag(settled)
    onReorderFolders(nextIds)
    if (settleTimer.current) window.clearTimeout(settleTimer.current)
    // 兜底：保存失败 / 顺序没变化时最多等 800ms，避免行一直悬在半空
    settleTimer.current = window.setTimeout(() => {
      dragRef.current = null
      setDrag(null)
    }, 800)
  }

  // 新顺序已经落到 folders 上时，本帧就直接按「没有拖拽」渲染：
  // 否则 DOM 已经换序、行上的 transform 还残留一帧，会出现闪一下的跳动。
  const orderApplied =
    Boolean(drag?.settling && drag.nextIds) &&
    folders
      .filter((item) => item.parentId === drag?.parentId && item.selectable && item.icon === "folder")
      .map((item) => item.id)
      .join("|") === (drag?.nextIds ?? []).join("|")
  const viewDrag = orderApplied ? null : drag

  // 顺序到位后清掉过渡态（视觉上已经由 viewDrag 撤掉，这里只回收状态）
  useEffect(() => {
    if (!orderApplied) return
    if (settleTimer.current) window.clearTimeout(settleTimer.current)
    dragRef.current = null
    setDrag(null)
  }, [orderApplied])

  useEffect(
    () => () => {
      if (settleTimer.current) window.clearTimeout(settleTimer.current)
    },
    []
  )

  return (
    <aside className="mac-material-sidebar flex h-full w-[220px] shrink-0 flex-col px-2.5 pb-2 pt-2.5">
      <nav aria-label="文件夹" className="flex min-h-0 flex-1 flex-col">
        <ScrollArea
          className="min-h-0 flex-1"
          viewportRef={navRef}
          viewportClassName="flex flex-col gap-px"
        >
        {accountEmail ? (
          <ContextMenu>
            <ContextMenuTrigger asChild>
              <button
                type="button"
                title={accountEmail}
                aria-expanded={accountExpanded}
                aria-label={accountExpanded ? "收起账户文件夹" : "展开账户文件夹"}
                onClick={toggleAccount}
                className="mb-1 flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-mac-callout font-medium text-mac-label transition-colors hover:bg-mac-fill-quaternary"
              >
                <HardDrives className="size-3.5 shrink-0 text-mac-label-secondary" />
                <span className="truncate">{accountEmail}</span>
                <span className="ml-auto shrink-0">
                  {accountExpanded ? <CaretDown className="size-3.5" /> : <CaretRight className="size-3.5" />}
                </span>
              </button>
            </ContextMenuTrigger>
            <ContextMenuContent className="w-44">
              <ContextMenuItem onSelect={onManageMailbox}>
                <EnvelopeSimple className="size-3.5 text-mac-label-secondary" />
                邮箱管理
              </ContextMenuItem>
              <ContextMenuItem onSelect={onOpenArchive}>
                <ClockCounterClockwise className="size-3.5 text-mac-label-secondary" />
                自动存档
              </ContextMenuItem>
              <ContextMenuItem onSelect={onManageFolders}>
                <Folders className="size-3.5 text-mac-label-secondary" />
                选择文件夹
              </ContextMenuItem>
            </ContextMenuContent>
          </ContextMenu>
        ) : null}
        {folders.map((folder) => {
          if (!accountExpanded) return null
          const Icon = folderIcons[folder.icon] ?? Folder
          if (hidden.has(folder.id)) return null
          const indent = folder.depth * 14
          const expanded = !collapsedGroups.includes(folder.id)

          if (!folder.selectable) {
            return (
              <Fragment key={folder.id}>
                <button
                  title={folder.label}
                  aria-expanded={expanded}
                  onClick={() => toggleGroup(folder.id)}
                  className="flex h-7 shrink-0 items-center gap-2.5 rounded-md pl-[30px] pr-2 text-mac-callout font-medium text-mac-label transition-colors hover:bg-mac-fill-quaternary"
                  style={{ paddingLeft: 30 + indent }}
                >
                  <Icon className="size-[15px] shrink-0 text-mac-label-secondary" />
                  <span className="truncate">{folder.label}</span>
                  <span className="ml-auto text-mac-label-secondary">
                    {expanded ? <CaretDown className="size-3.5" /> : <CaretRight className="size-3.5" />}
                  </span>
                </button>
              </Fragment>
            )
          }

          const active = folder.id === folderId && !activeLabel && !attachmentsActive
          const count = countModeOf(folder.id) === "total" ? totalOf(folder.id) : unreadOf(folder.id)
          // 只有自建文件夹（服务端 role = null 且可选）支持拖拽排序
          const reorderable = folder.selectable && folder.icon === "folder"
          const dragActive = viewDrag?.active ? viewDrag : null
          const dragIndex = dragActive ? dragActive.ids.indexOf(folder.id) : -1
          const isDragged = dragActive?.id === folder.id
          let dragOffset = 0
          if (dragActive && !isDragged && dragIndex >= 0) {
            if (dragIndex > dragActive.index && dragIndex <= dragActive.target) dragOffset = -DRAG_SLOT
            else if (dragIndex < dragActive.index && dragIndex >= dragActive.target) dragOffset = DRAG_SLOT
          }
          const row = (
            <button
                title={folder.label}
                aria-current={active ? "true" : undefined}
                onClick={() => {
                  // 刚拖完的那次 click 不算选中
                  if (suppressClick.current) {
                    suppressClick.current = false
                    return
                  }
                  onSelectFolder(folder.id)
                }}
                // 右键非当前文件夹时先切到它（与邮件行一致，2026-12-04 用户要求）
                onContextMenu={() => {
                  if (!active) onSelectFolder(folder.id)
                }}
                onPointerDown={reorderable ? (event) => dragBegin(event, folder) : undefined}
                onPointerMove={reorderable ? dragMove : undefined}
                onPointerUp={reorderable ? dragEnd : undefined}
                onPointerCancel={reorderable ? dragEnd : undefined}
                className={cn(
                  "flex h-7 shrink-0 items-center gap-2.5 rounded-md pl-[30px] pr-2 text-mac-callout transition-colors",
                  active
                    ? "bg-mac-sidebar-selection font-bold text-mac-label"
                    : "text-mac-label hover:bg-mac-fill-quaternary",
                  // 让位动画：被拖项跟着指针（关掉过渡），其他项 150ms 平移；
                  // 松手后的 settling 阶段被拖项也从指针位置滑进目标槽位
                  isDragged && dragActive && "relative z-20 bg-mac-sidebar-selection",
                  isDragged && dragActive && !dragActive.settling && "transition-none",
                  isDragged && dragActive?.settling && "transition-transform duration-150 ease-out",
                  dragOffset !== 0 && "transition-transform duration-150 ease-out"
                )}
                style={{
                  paddingLeft: 30 + indent,
                  transform: isDragged && dragActive
                    ? `translateY(${dragActive.settling ? (dragActive.target - dragActive.index) * DRAG_SLOT : dragActive.dy}px)`
                    : dragOffset !== 0
                      ? `translateY(${dragOffset}px)`
                      : undefined,
                  touchAction: reorderable ? "none" : undefined
                }}
              >
                <Icon className={cn("size-[15px] shrink-0", active ? "text-primary" : "text-mac-label-secondary")} />
                <span className="truncate">{folder.label}</span>
                {count || active ? (
                  <span className={countClass(folder.id, active)}>{count}</span>
                ) : null}
            </button>
          )
          const isTrash = trashFolderId !== undefined && folder.id === trashFolderId && onEmptyTrash
          const trashLabel = "清空已删除" + (trashCount ? "（" + trashCount + " 封）" : "")
          const emptyLabel = "清空文件夹…"
          return (
            <Fragment key={folder.id}>
              <ContextMenu>
                <ContextMenuTrigger asChild>{row}</ContextMenuTrigger>
                <ContextMenuContent className="w-48">
                  {/* 已删除文件夹只保留「清空已删除」：清理时标已读没有意义（2026-12-07 用户要求） */}
                  {!isTrash ? (
                    <ContextMenuItem
                      disabled={unreadOf(folder.id) === 0}
                      onSelect={() => onMarkAllRead(folder.id)}
                    >
                      <EnvelopeOpen className="size-3.5 text-mac-label-secondary" />
                      全部标为已读
                    </ContextMenuItem>
                  ) : null}
                  {countMenu(folder.id)}
                  {/* 清空 / 永久删除这类破坏性动作统一压到菜单最底部（2026-12-07 用户要求） */}
                  <ContextMenuSeparator />
                  {isTrash ? (
                    <ContextMenuItem variant="destructive" onSelect={onEmptyTrash}>
                      <Trash className="size-3.5" />
                      {trashLabel}
                    </ContextMenuItem>
                  ) : (
                    <ContextMenuItem
                      disabled={totalOf(folder.id) === 0}
                      onSelect={() => onEmptyFolder(folder.id)}
                    >
                      <Broom className="size-3.5 text-mac-label-secondary" />
                      {emptyLabel}
                    </ContextMenuItem>
                  )}
                </ContextMenuContent>
              </ContextMenu>
            </Fragment>
          )
        })}

        {localFolders.length > 0 ? (
          <div className="mt-1 flex shrink-0 flex-col gap-px">
            <div className="mx-2 mb-1 h-px bg-border" aria-hidden />
            <div className="group relative flex h-7 shrink-0 items-center rounded-md text-mac-callout font-medium text-mac-label transition-colors hover:bg-mac-fill-quaternary">
              <button
                type="button"
                aria-expanded={localExpanded}
                onClick={() => setLocalExpanded((value) => !value)}
                className="flex h-7 min-w-0 flex-1 items-center gap-1.5 pl-2 pr-2 text-left"
              >
                <Archive className="size-3.5 shrink-0 text-mac-label-secondary" />
                <span className="truncate">MailDesk</span>
                <span className="ml-auto shrink-0 text-mac-label-secondary">
                  {localExpanded ? <CaretDown className="size-3.5" /> : <CaretRight className="size-3.5" />}
                </span>
              </button>
              {/* 「+」常驻在箭头左侧；绝对定位，不挤占箭头位置 */}
              <Tip label="新建文件夹">
                <button
                  type="button"
                  aria-label="新建文件夹"
                  onClick={onCreateLocalFolder}
                  className="absolute right-[26px] top-1/2 flex size-5 -translate-y-1/2 items-center justify-center rounded text-mac-label-secondary transition-colors hover:bg-foreground/10"
                >
                  <Plus className="size-3.5" />
                </button>
              </Tip>
            </div>
            {localExpanded
              ? localFolders.map((folder) => {
                  const active = folder.id === folderId && !activeLabel && !attachmentsActive
                  const count = countModeOf(folder.id) === "total" ? totalOf(folder.id) : unreadOf(folder.id)
                  const Icon = folder.archiveAccountId ? Archive : folder.role === "trash" ? Trash : Folder
                  const fixed = Boolean(folder.archiveAccountId)
                  // 「已删除」是本地回收站：右键只有清空已删除
                  const isLocalTrash = folder.role === "trash"
                  const row = (
                    <button
                      type="button"
                      title={folder.name}
                      aria-current={active ? "true" : undefined}
                      onClick={() => onSelectFolder(folder.id)}
                      onContextMenu={() => {
                        if (!active) onSelectFolder(folder.id)
                      }}
                      className={cn(
                        "flex h-7 shrink-0 items-center gap-2.5 rounded-md px-2 pl-[30px] text-mac-callout transition-colors",
                        active ? "bg-mac-sidebar-selection font-bold text-mac-label" : "text-mac-label hover:bg-mac-fill-quaternary"
                      )}
                    >
                      <Icon
                        className={cn("size-[15px] shrink-0", active ? "text-primary" : "text-mac-label-secondary")}
                      />
                      <span className="truncate">{folder.name}</span>
                      {count ? (
                        <span className={countClass(folder.id, active)}>{count}</span>
                      ) : null}
                    </button>
                  )
                  // 账户归档文件夹不可重命名，但允许连同归档邮件一起删除（二次确认，下次归档会自动重建）；
                  // 「已删除」是回收站，只提供「清空已删除」。
                  return fixed || isLocalTrash ? (
                    <ContextMenu key={folder.id}>
                      <ContextMenuTrigger asChild>{row}</ContextMenuTrigger>
                      <ContextMenuContent className="w-48">
                        {countMenu(folder.id)}
                        {isLocalTrash ? (
                          // 回收站为空时不禁用（否则红字看起来能点、实际没有 hover）：
                          // 与服务端「已删除」一致，点了只给一句「已删除是空的」
                          <>
                            <ContextMenuSeparator />
                            <ContextMenuItem
                              variant="destructive"
                              onSelect={() => onEmptyLocalTrash?.(folder.id)}
                            >
                              <Trash className="size-3.5" />
                              {"清空已删除" + (totalOf(folder.id) ? "（" + totalOf(folder.id) + " 封）" : "")}
                            </ContextMenuItem>
                          </>
                        ) : (
                          <>
                            <ContextMenuItem
                              disabled={totalOf(folder.id) === 0}
                              onSelect={() => onEmptyFolder(folder.id)}
                            >
                              <Broom className="size-3.5 text-mac-label-secondary" />
                              清空文件夹…
                            </ContextMenuItem>
                            {folder.archiveAccountId ? (
                              <>
                                <ContextMenuSeparator />
                                <ContextMenuItem
                                  variant="destructive"
                                  onSelect={() => onDeleteLocalFolder(folder)}
                                >
                                  <Trash className="size-3.5" />
                                  删除文件夹
                                </ContextMenuItem>
                              </>
                            ) : null}
                          </>
                        )}
                      </ContextMenuContent>
                    </ContextMenu>
                  ) : (
                    <ContextMenu key={folder.id}>
                      <ContextMenuTrigger asChild>{row}</ContextMenuTrigger>
                      <ContextMenuContent className="w-40">
                        <ContextMenuItem onSelect={() => onRenameLocalFolder(folder)}>
                          <PencilSimple className="size-3.5 text-mac-label-secondary" />
                          重命名
                        </ContextMenuItem>
                        {countMenu(folder.id)}
                        <ContextMenuSeparator />
                        <ContextMenuItem variant="destructive" onSelect={() => onDeleteLocalFolder(folder)}>
                          <Trash className="size-3.5" />
                          删除文件夹
                        </ContextMenuItem>
                      </ContextMenuContent>
                    </ContextMenu>
                  )
                })
              : null}
          </div>
        ) : null}
        </ScrollArea>
      </nav>

      {!showLabels || labels.length === 0 ? null : (
        <>
          <div className="mt-5 mb-1.5 px-2 text-mac-subheadline font-medium uppercase tracking-[0.04em] text-mac-label-secondary">
            标签
          </div>
          <div className="flex flex-col gap-px">
            {labels.map((label) => {
              const active = activeLabel === label.name
              return (
                <button
                  key={label.name}
                  onClick={() => onSelectLabel(label.name)}
                  className={cn(
                    "flex h-8 items-center gap-2.5 rounded-md px-2 text-mac-body transition-colors",
                    active ? "bg-mac-sidebar-selection font-medium text-mac-label" : "text-mac-label hover:bg-mac-fill-quaternary"
                  )}
                >
                  <span className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: label.color }} />
                  <span className="truncate">{label.name}</span>
                </button>
              )
            })}
          </div>
        </>
      )}

      <div className="mt-auto flex flex-col gap-1">
        <Tip label="附件管理">
          <button
            onClick={onOpenAttachments}
            aria-current={attachmentsActive ? "page" : undefined}
            className={cn(
              "flex h-7 items-center gap-1.5 rounded-md px-2 text-mac-subheadline transition-colors",
              attachmentsActive
                ? "bg-mac-sidebar-selection font-medium text-mac-label"
                : "text-mac-label-secondary hover:bg-mac-fill-quaternary hover:text-mac-label"
            )}
          >
            <Paperclip className={cn("size-3.5 shrink-0", attachmentsActive && "text-primary")} />
            <span className="truncate">附件管理</span>
          </button>
        </Tip>
        <div className="flex h-7 items-center rounded-md text-mac-subheadline text-mac-label-secondary transition-colors hover:bg-mac-fill-quaternary">
          <Tip label={syncLabel}>
            <button onClick={onSync} className="flex h-7 min-w-0 flex-1 items-center gap-1.5 px-2">
              <ArrowsClockwise className={cn("size-3 shrink-0", syncing && "animate-spin text-primary")} />
              <span className={cn("truncate", syncFailed && "text-destructive")}>{syncLabel}</span>
            </button>
          </Tip>
          <Tip label="同步详情">
            <button
              onClick={onOpenSyncStatus}
              aria-label="同步详情"
              className="mr-1 flex size-5 shrink-0 items-center justify-center rounded text-mac-label-secondary/70 transition-colors hover:bg-foreground/10 hover:text-mac-label"
            >
              <Pulse className="size-3" />
            </button>
          </Tip>
        </div>

        {/* 设置入口只在侧栏底部，标题栏不再重复 */}
        <Tip label="设置 (Ctrl ,)">
          <button
            onClick={onOpenSettings}
            className="flex h-7 items-center gap-1.5 rounded-md px-2 text-mac-subheadline text-mac-label-secondary transition-colors hover:bg-mac-fill-quaternary hover:text-mac-label"
          >
            <Gear className="size-4 shrink-0" />
            <span>设置</span>
          </button>
        </Tip>
      </div>
    </aside>
  )
}
