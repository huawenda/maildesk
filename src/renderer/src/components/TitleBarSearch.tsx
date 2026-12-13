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
  { id: "all", label: "全部", placeholder: "搜索邮件…" },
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
  /** 当前页签的搜索目标：附件管理页签用独立关键词，范围下拉只对邮件搜索有意义 */
  mode?: "mail" | "attachments"
  attachmentQuery?: string
  onAttachmentQueryChange?: (value: string) => void
}

/**
 * 标题栏常驻的搜索组合胶囊：左侧范围下拉（默认「全部」，可切发件人 / 收件人 / 标题 / 正文），
 * 右侧输入框。邮件列表与附件管理共用这一个胶囊，按当前页签决定搜谁。
 * 范围区宽度固定，切换页签时输入框起始位置不变，不会抖动。
 */
export function TitleBarSearch({
  query,
  onQueryChange,
  scope,
  onScopeChange,
  focusToken,
  onOpenChange,
  mode = "mail",
  attachmentQuery,
  onAttachmentQueryChange
}: TitleBarSearchProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  // 范围浮层以整个胶囊为锚点（而不是搜索范围按钮），这样浮层左边缘与胶囊左边缘对齐
  const shellRef = useRef<HTMLDivElement>(null)
  const current = SCOPES.find((item) => item.id === scope) ?? SCOPES[0]
  const attachmentMode = mode === "attachments"
  const value = attachmentMode ? (attachmentQuery ?? "") : query
  const changeQuery = (next: string) =>
    attachmentMode ? onAttachmentQueryChange?.(next) : onQueryChange(next)
  const placeholder = attachmentMode ? "搜索文件名 / 主题 / 发件人" : current.placeholder

  useEffect(() => {
    if (focusToken > 0) inputRef.current?.focus()
  }, [focusToken])

  return (
    <div className="pointer-events-auto relative w-[240px] shrink-0 [-webkit-app-region:no-drag]">
      <div ref={shellRef} className="flex h-6 items-center rounded-full border border-mac-border bg-card pr-1.5">
        <MagnifyingGlass className="ml-2.5 size-2.5 shrink-0 text-mac-label-secondary" />

        {/* 范围区只在邮件搜索出现；胶囊外宽固定 240，附件页把范围区整块让给输入框，
            标题栏其他控件不会跟着动 */}
        {attachmentMode ? null : (
          <>
            <div className="flex w-16 shrink-0 items-center">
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
                <DropdownMenuContent align="start" sideOffset={6} anchor={shellRef} className="w-32">
                  <DropdownMenuRadioGroup value={scope} onValueChange={(value) => onScopeChange(value as SearchScope)}>
                    {SCOPES.map((item) => (
                      <DropdownMenuRadioItem key={item.id} value={item.id} className="text-mac-callout">
                        {item.label}
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>

            <span className="h-3 w-px shrink-0 bg-mac-label-quaternary" />
          </>
        )}

        <input
          ref={inputRef}
          value={value}
          onChange={(event) => changeQuery(event.target.value)}
          placeholder={placeholder}
          aria-label={attachmentMode ? "搜索附件" : "搜索邮件"}
          className={cn(
            "h-full min-w-0 flex-1 bg-transparent pl-2 pr-2 text-mac-callout text-mac-label outline-none",
            "placeholder:text-mac-label-secondary"
          )}
          onKeyDown={(event) => {
            // 输入法组词中的 Esc 是取消候选，不是清空搜索
            if (event.nativeEvent.isComposing) return
            if (event.key === "Escape") {
              event.preventDefault()
              if (value) changeQuery("")
              else event.currentTarget.blur()
            }
          }}
        />

        {value ? (
          <button
            type="button"
            aria-label="清空搜索"
            onClick={() => {
              changeQuery("")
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
