import {
  ArrowsDownUp,
  CaretDown,
  CaretRight,
  Copy,
  Envelope,
  EnvelopeOpen,
  FolderSimple,
  Trash
} from "@phosphor-icons/react"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger
} from "@/components/ui/context-menu"
import { cn } from "@/lib/utils"

/** 日期分组条：整行铺满列表宽度、可点击折叠；右侧带该组邮件数 */
export function GroupHeader({
  label,
  count,
  compact,
  floating = false,
  collapsed,
  onToggle,
  ids,
  onToggleAll,
  onSetReadMany,
  onRequestTransfer,
  onDeleteMany,
  onRequestPurge,
  permanentDelete
}: {
  label: string
  count: number
  compact: boolean
  /** 吸顶浮层：实心底色 + 轻阴影，避免下方邮件行透上来 */
  floating?: boolean
  collapsed: boolean
  onToggle: () => void
  /** 本组所有邮件的 id：右键菜单里的批量操作都作用在它们上面 */
  ids: string[]
  onToggleAll?: () => void
  onSetReadMany?: (ids: string[], read: boolean) => void
  onRequestTransfer?: (mode: "move" | "copy", ids: string[]) => void
  onDeleteMany?: (ids: string[]) => void
  onRequestPurge?: (ids: string[], label: string) => void
  permanentDelete?: boolean
}) {
  const menu =
    ids.length > 0 ? (
      // 菜单项统一带图标（与邮件行右键菜单同口径）；宽度固定 208px，保证「移到已删除（本组全部）」不换行
      <ContextMenuContent className="w-52 whitespace-nowrap">
        <ContextMenuItem onSelect={onToggle}>
          {collapsed ? (
            <CaretRight className="size-3.5 text-mac-label-secondary" />
          ) : (
            <CaretDown className="size-3.5 text-mac-label-secondary" />
          )}
          {collapsed ? "展开本组" : "折叠本组"}
        </ContextMenuItem>
        <ContextMenuItem onSelect={onToggleAll ?? onToggle}>
          <ArrowsDownUp className="size-3.5 text-mac-label-secondary" />
          展开 / 折叠所有组
        </ContextMenuItem>
        <ContextMenuSeparator />
        {onSetReadMany ? (
          <>
            <ContextMenuItem onSelect={() => onSetReadMany(ids, true)}>
              <EnvelopeOpen className="size-3.5 text-mac-label-secondary" />
              全部标为已读
            </ContextMenuItem>
            <ContextMenuItem onSelect={() => onSetReadMany(ids, false)}>
              <Envelope className="size-3.5 text-mac-label-secondary" />
              全部标为未读
            </ContextMenuItem>
          </>
        ) : null}
        {onRequestTransfer ? (
          <ContextMenuSub>
            <ContextMenuSubTrigger>
              <FolderSimple className="size-3.5 text-mac-label-secondary" />
              移动到…
            </ContextMenuSubTrigger>
            <ContextMenuSubContent className="w-48 whitespace-nowrap">
              <ContextMenuItem onSelect={() => onRequestTransfer("move", ids)}>
                <FolderSimple className="size-3.5 text-mac-label-secondary" />
                移动到文件夹…
              </ContextMenuItem>
              <ContextMenuItem onSelect={() => onRequestTransfer("copy", ids)}>
                <Copy className="size-3.5 text-mac-label-secondary" />
                复制到文件夹…
              </ContextMenuItem>
            </ContextMenuSubContent>
          </ContextMenuSub>
        ) : null}
        {onDeleteMany ? (
          // 删除类动作统一危险色，并与上面的操作之间画一条分隔线（与邮件行右键菜单同口径）
          <>
            <ContextMenuSeparator />
            <ContextMenuItem
              variant="destructive"
              onSelect={() =>
                permanentDelete && onRequestPurge ? onRequestPurge(ids, label) : onDeleteMany(ids)
              }
            >
              <Trash className="size-3.5" />
              {permanentDelete ? "永久删除本组全部邮件" : "移到已删除（本组全部）"}
            </ContextMenuItem>
          </>
        ) : null}
      </ContextMenuContent>
    ) : null

  // 标准视图保留原来的灰底圆角条：有上下箭头、半角括号计数
  if (!compact) {
    return (
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={!collapsed}
            className={cn(
              "flex h-full w-full items-center gap-1.5 rounded-mac-item px-2 text-left text-mac-subheadline font-medium text-mac-label-secondary transition-colors",
              floating ? "bg-mac-fill-tertiary" : "bg-mac-fill-quaternary hover:bg-mac-fill-tertiary"
            )}
          >
            {collapsed ? (
              <CaretRight className="size-3 shrink-0 opacity-70" />
            ) : (
              <CaretDown className="size-3 shrink-0 opacity-70" />
            )}
            <span>{label}</span>
            <span className="tabular-nums text-muted-foreground">({count} 封)</span>
          </button>
        </ContextMenuTrigger>
        {menu}
      </ContextMenu>
    )
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={!collapsed}
          className={cn(
            "flex h-full w-full items-center gap-1 px-2 text-left text-mac-callout font-semibold text-muted-foreground transition-colors",
            // 紧凑视图是无底色的纯文字组头条（QQ 邮箱口径，2026-11-24 用户指定）；吸顶时必须实底，否则下方行会透上来
            floating ? "bg-card" : "bg-transparent hover:bg-row-hover"
          )}
        >
          {/* 展开/折叠箭头放在组头右侧（2026-12-07 用户要求），左侧直接留给组名 */}
          <span>
            {label}
            <span className="tabular-nums text-muted-foreground">（{count} 封）</span>
          </span>
          {collapsed ? (
            <CaretRight className="size-3 shrink-0 opacity-70" />
          ) : (
            <CaretDown className="size-3 shrink-0 opacity-70" />
          )}
        </button>
      </ContextMenuTrigger>
      {menu}
    </ContextMenu>
  )
}
