import { ClockCounterClockwise, EnvelopeSimple, GearSix, List, PencilSimple, Plus, Trash } from "@phosphor-icons/react"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu"
import type { Account } from "@shared/types"
import { Tip, Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"

const accountName = (account: Account) => account.displayName || account.email

interface AccountMenuProps {
  accounts: Account[]
  activeAccountId: string | null
  onSelect: (id: string) => void
  onAdd: () => void
  onEdit: (id: string) => void
  onDelete: (id: string) => void
  /** 当前账户的邮箱管理 / 自动存档：不必再记「右键账户标题」 */
  onManageMailbox?: () => void
  onOpenArchive?: () => void
  onOpenSettings?: () => void
  triggerClassName?: string
  /** 浮层开合：标题栏据此在浮层打开期间退出拖动区，好让点标题栏能收起它 */
  onOpenChange?: (open: boolean) => void
}

/**
 * 标题栏左上角的 ☰（2026-11-27 用户要求，取 OpenCode 的左上角样式）：
 * 账户切换与管理都收在这个菜单里：每行可切换、编辑、删除，底部是添加账户。
 * 编辑/删除各自打开独立的表单弹窗，不在弹窗里再做一层列表（2026-11-28）。
 */
export function AccountMenu({
  accounts,
  activeAccountId,
  onSelect,
  onAdd,
  onEdit,
  onDelete,
  onManageMailbox,
  onOpenArchive,
  onOpenSettings,
  triggerClassName,
  onOpenChange
}: AccountMenuProps) {
  const active = accounts.find((item) => item.id === activeAccountId) ?? accounts[0] ?? null

  return (
    <Tooltip>
      <DropdownMenu onOpenChange={onOpenChange}>
        <TooltipTrigger
          render={
            <DropdownMenuTrigger
              render={
                <button type="button" aria-label="菜单" className={triggerClassName}>
                  <List className="size-4" />
                </button>
              }
            />
          }
        />
        <DropdownMenuContent align="start" className="w-72">
        <DropdownMenuLabel className="px-3 pt-1 pb-2 text-mac-callout font-semibold">菜单</DropdownMenuLabel>
        <DropdownMenuSeparator className="-mx-1 mt-0 mb-2" />
        {accounts.length === 0 ? (
          <DropdownMenuItem disabled className="text-mac-body">
            还没有账户
          </DropdownMenuItem>
        ) : (
          <DropdownMenuRadioGroup value={activeAccountId ?? ""} onValueChange={onSelect}>
            {accounts.map((item) => (
              <div key={item.id} className="flex items-center gap-0.5 rounded-sm pr-1">
                <DropdownMenuRadioItem value={item.id} className="min-w-0 flex-1 text-mac-body">
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate">{accountName(item)}</span>
                    {item.displayName ? (
                      <span className="truncate text-mac-subheadline text-muted-foreground">{item.email}</span>
                    ) : null}
                  </span>
                </DropdownMenuRadioItem>
                <Tip label="编辑账户">
                  <DropdownMenuItem
                    onSelect={() => onEdit(item.id)}
                    aria-label={`编辑 ${item.email}`}
                    className="size-7 shrink-0 justify-center p-0 text-muted-foreground"
                  >
                    <PencilSimple className="size-3.5" />
                  </DropdownMenuItem>
                </Tip>
                <Tip label="删除账户">
                  <DropdownMenuItem
                    onSelect={() => onDelete(item.id)}
                    aria-label={`删除 ${item.email}`}
                    className="size-7 shrink-0 justify-center p-0 text-muted-foreground focus:text-destructive"
                  >
                    <Trash className="size-3.5" />
                  </DropdownMenuItem>
                </Tip>
              </div>
            ))}
          </DropdownMenuRadioGroup>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onSelect={() => active && onManageMailbox?.()}
          disabled={!active || !onManageMailbox}
          className="text-mac-body"
        >
          <EnvelopeSimple className="mr-2 size-3.5" />
          邮箱管理
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => active && onOpenArchive?.()}
          disabled={!active || !onOpenArchive}
          className="text-mac-body"
        >
          <ClockCounterClockwise className="mr-2 size-3.5" />
          自动存档
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => onOpenSettings?.()}
          disabled={!onOpenSettings}
          className="text-mac-body"
        >
          <GearSix className="mr-2 size-3.5" />
          设置
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onAdd} className="text-mac-body">
          <Plus className="mr-2 size-3.5" />
          添加账户
        </DropdownMenuItem>
      </DropdownMenuContent>
      </DropdownMenu>
      <TooltipContent>{active ? `账户：${active.email}` : "添加账户"}</TooltipContent>
    </Tooltip>
  )
}
