import { useEffect, useRef } from "react"
import { CaretDown, MagnifyingGlass, X } from "@phosphor-icons/react"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu"
import { cn } from "@/lib/utils"

export type SearchScope = "all" | "from" | "to" | "subject" | "body"

const SCOPES: { id: SearchScope; label: string; placeholder: string }[] = [
  { id: "all", label: "全部字段", placeholder: "搜索邮件…" },
  { id: "from", label: "发件人", placeholder: "搜索发件人…" },
  { id: "to", label: "收件人", placeholder: "搜索收件人或抄送…" },
  { id: "subject", label: "标题", placeholder: "搜索邮件标题…" },
  { id: "body", label: "正文", placeholder: "搜索正文内容…" }
]

interface TitleBarSearchProps {
  query: string
  onQueryChange: (value: string) => void
  scope: SearchScope
  onScopeChange: (scope: SearchScope) => void
  /** 每次都自增：Ctrl+K / / 时把焦点送回输入框 */
  focusToken: number
  /** 范围浮层开合：标题栏据此在浮层打开期间退出拖动区，好让点标题栏能收起它 */
  onOpenChange?: (open: boolean) => void
}

/**
 * 标题栏常驻的搜索组合胶囊：左侧范围下拉（发件人 / 收件人 / 标题 / 正文），右侧输入框。
 * 结果不用浮层，直接在邮件列表里以筛选后的形式呈现。
 */
export function TitleBarSearch({
  query,
  onQueryChange,
  scope,
  onScopeChange,
  focusToken,
  onOpenChange
}: TitleBarSearchProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  const current = SCOPES.find((item) => item.id === scope) ?? SCOPES[0]

  useEffect(() => {
    if (focusToken > 0) inputRef.current?.focus()
  }, [focusToken])

  return (
    <div className="pointer-events-auto absolute left-1/2 top-1/2 w-[min(420px,calc(100vw-420px))] -translate-x-1/2 -translate-y-1/2 [-webkit-app-region:no-drag]">
      <div className="mac-glass flex h-6 items-center rounded-full pr-1.5">
        <MagnifyingGlass className="ml-2.5 size-2.5 shrink-0 text-mac-label-secondary" />

        <DropdownMenu onOpenChange={onOpenChange}>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={`搜索范围：${current.label}`}
              className="flex h-4 shrink-0 items-center gap-0.5 rounded-full pl-1.5 pr-1.5 text-mac-subheadline text-mac-label-secondary transition-colors hover:text-mac-label data-[state=open]:text-mac-label data-[popup-open]:text-mac-label"
            >
              {current.label}
              <CaretDown className="size-2.5 opacity-70" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" sideOffset={10} className="w-32">
            <DropdownMenuRadioGroup value={scope} onValueChange={(value) => onScopeChange(value as SearchScope)}>
              {SCOPES.map((item) => (
                <DropdownMenuRadioItem key={item.id} value={item.id} className="text-[12.5px]">
                  {item.label}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>

        <span className="h-3 w-px shrink-0 bg-mac-label-quaternary" />

        <input
          ref={inputRef}
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          placeholder={current.placeholder}
          aria-label="搜索邮件"
          className={cn(
            "h-full min-w-0 flex-1 bg-transparent pl-2 pr-2 text-[12px] text-mac-label outline-none",
            "placeholder:text-mac-label-secondary"
          )}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault()
              if (query) onQueryChange("")
              else event.currentTarget.blur()
            }
          }}
        />

        {query ? (
          <button
            type="button"
            aria-label="清空搜索"
            onClick={() => {
              onQueryChange("")
              inputRef.current?.focus()
            }}
            className="flex size-4 shrink-0 items-center justify-center rounded-full text-mac-label-secondary transition-colors hover:bg-mac-fill-tertiary hover:text-mac-label"
          >
            <X className="size-2.5" />
          </button>
        ) : null}
      </div>
    </div>
  )
}
