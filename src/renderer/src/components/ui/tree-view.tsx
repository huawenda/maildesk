"use client"

import * as React from "react"
import { ChevronRightIcon } from "lucide-react"

import { cn } from "@/lib/utils"

type TreeViewContextValue = {
  value: string | null
  expanded: string[]
  // The item that Tab moves focus to: the last one focused.
  active: string | null
  select: (value: string) => void
  toggle: (value: string, open?: boolean) => void
  setActive: (value: string) => void
}

const TreeViewContext = React.createContext<TreeViewContextValue | null>(null)
const TreeViewLevelContext = React.createContext(1)

function useTreeView() {
  const context = React.useContext(TreeViewContext)
  if (!context) throw new Error("TreeViewItem must be used within a TreeView.")
  return context
}

function itemsOf(root: HTMLElement | null) {
  return Array.from(root?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? [])
}

// An outline view: rows that open and close with a disclosure triangle,
// indented by level, like the file tree in Xcode's navigator or Finder's
// list view. Select with a click or the arrow keys; Right and Left open and
// close a row, and a double-click toggles it. The selection is accent blue
// while the tree has focus and grey when it doesn't.
function TreeView({
  className,
  ref,
  value: valueProp,
  defaultValue = null,
  onValueChange,
  expanded: expandedProp,
  defaultExpanded = [],
  onExpandedChange,
  onKeyDown,
  children,
  ...props
}: Omit<React.ComponentProps<"div">, "defaultValue"> & {
  value?: string | null
  defaultValue?: string | null
  onValueChange?: (value: string) => void
  expanded?: string[]
  defaultExpanded?: string[]
  onExpandedChange?: (expanded: string[]) => void
}) {
  const [uncontrolledValue, setUncontrolledValue] = React.useState(defaultValue)
  const [uncontrolledExpanded, setUncontrolledExpanded] = React.useState(defaultExpanded)
  const [active, setActive] = React.useState<string | null>(null)
  const root = React.useRef<HTMLDivElement | null>(null)
  const value = valueProp === undefined ? uncontrolledValue : valueProp
  const expanded = expandedProp ?? uncontrolledExpanded

  const context = React.useMemo<TreeViewContextValue>(
    () => ({
      value,
      expanded,
      active,
      setActive,
      select(next) {
        if (valueProp === undefined) setUncontrolledValue(next)
        onValueChange?.(next)
      },
      toggle(item, open = !expanded.includes(item)) {
        if (open === expanded.includes(item)) return
        const next = open ? [...expanded, item] : expanded.filter((entry) => entry !== item)
        if (expandedProp === undefined) setUncontrolledExpanded(next)
        onExpandedChange?.(next)
      },
    }),
    [value, expanded, active, valueProp, expandedProp, onValueChange, onExpandedChange]
  )

  // Keep one row reachable with Tab, also after the one focused last was
  // closed away or removed.
  React.useEffect(() => {
    const values = itemsOf(root.current).map((item) => item.dataset.value)
    if (active !== null && values.includes(active)) return
    const next = value !== null && values.includes(value) ? value : values[0]
    if (next !== undefined && next !== active) setActive(next)
  }, [active, value, expanded, children])

  return (
    <TreeViewContext.Provider value={context}>
      <div
        ref={(node) => {
          root.current = node
          if (typeof ref === "function") return ref(node)
          if (ref) ref.current = node
        }}
        role="tree"
        data-slot="tree-view"
        className={cn("group/tree-view flex min-w-0 flex-col text-mac-body text-mac-label", className)}
        onKeyDown={(event) => {
          onKeyDown?.(event)
          const items = itemsOf(root.current)
          const current = (event.target as HTMLElement).closest<HTMLElement>('[role="treeitem"]')
          const index = current ? items.indexOf(current) : -1
          if (!current || index < 0 || event.defaultPrevented) return
          const item = current.dataset.value ?? ""
          const level = Number(current.getAttribute("aria-level"))
          const open = current.getAttribute("aria-expanded")
          let target: HTMLElement | undefined
          switch (event.key) {
            case "ArrowDown":
              target = items[index + 1]
              break
            case "ArrowUp":
              target = items[index - 1]
              break
            case "Home":
              target = items[0]
              break
            case "End":
              target = items.at(-1)
              break
            case "ArrowRight":
              if (open === "false") context.toggle(item, true)
              else if (open === "true") target = items[index + 1]
              break
            case "ArrowLeft":
              if (open === "true") context.toggle(item, false)
              else target = items.slice(0, index).findLast((entry) => Number(entry.getAttribute("aria-level")) < level)
              break
            case "Enter":
            case " ":
              context.select(item)
              break
            default:
              return
          }
          event.preventDefault()
          if (!target) return
          target.focus()
          // Like an outline view, the selection follows the arrow keys.
          context.select(target.dataset.value ?? "")
        }}
        {...props}
      >
        {children}
      </div>
    </TreeViewContext.Provider>
  )
}

// A row of the tree. Nest TreeViewItems inside it to give it a disclosure
// triangle; they show while it's open.
function TreeViewItem({
  className,
  value,
  label,
  icon,
  badge,
  children,
  onClick,
  onDoubleClick,
  onFocus,
  style,
  ...props
}: Omit<React.ComponentProps<"div">, "children"> & {
  value: string
  label: React.ReactNode
  icon?: React.ReactNode
  badge?: React.ReactNode
  children?: React.ReactNode
}) {
  const context = useTreeView()
  const level = React.useContext(TreeViewLevelContext)
  const branch = React.Children.toArray(children).length > 0
  const open = branch && context.expanded.includes(value)

  return (
    <>
      <div
        role="treeitem"
        data-slot="tree-view-item"
        data-value={value}
        aria-level={level}
        aria-expanded={branch ? open : undefined}
        aria-selected={context.value === value}
        tabIndex={(context.active ?? context.value) === value ? 0 : -1}
        style={{ "--tree-view-level": level, ...style } as React.CSSProperties}
        className={cn(
          "group/tree-view-item flex min-h-[22px] shrink-0 cursor-default items-center gap-1.5 rounded-[5px] pr-2 pl-[calc(var(--tree-view-level)*16px_-_12px)] outline-none select-none aria-selected:bg-mac-selection-unfocused group-focus-within/tree-view:aria-selected:bg-mac-selection group-focus-within/tree-view:aria-selected:text-white [&:focus-visible:not([aria-selected=true])]:mac-focus-ring",
          className
        )}
        onClick={(event) => {
          onClick?.(event)
          if (!event.defaultPrevented) context.select(value)
        }}
        onDoubleClick={(event) => {
          onDoubleClick?.(event)
          if (branch && !event.defaultPrevented) context.toggle(value)
        }}
        onFocus={(event) => {
          onFocus?.(event)
          context.setActive(value)
        }}
        {...props}
      >
        <span
          data-slot="tree-view-item-disclosure"
          aria-hidden="true"
          onClick={(event) => {
            if (!branch) return
            event.stopPropagation()
            context.toggle(value)
          }}
          className="flex size-3 shrink-0 items-center justify-center text-mac-label-secondary group-focus-within/tree-view:group-aria-selected/tree-view-item:text-white/80"
        >
          {branch && (
            <ChevronRightIcon
              className={cn("size-3 transition-transform", open && "rotate-90")}
              strokeWidth={2.4}
            />
          )}
        </span>
        {icon && (
          <span
            data-slot="tree-view-item-icon"
            className="flex shrink-0 items-center [&_svg:not([class*='size-'])]:size-4"
          >
            {icon}
          </span>
        )}
        <span data-slot="tree-view-item-label" className="min-w-0 flex-1 truncate">
          {label}
        </span>
        {badge !== undefined && (
          <span
            data-slot="tree-view-item-badge"
            className="flex shrink-0 items-center text-mac-subheadline text-mac-label-secondary tabular-nums group-focus-within/tree-view:group-aria-selected/tree-view-item:text-white/80"
          >
            {badge}
          </span>
        )}
      </div>
      {open && (
        <TreeViewLevelContext.Provider value={level + 1}>
          {children}
        </TreeViewLevelContext.Provider>
      )}
    </>
  )
}

export { TreeView, TreeViewItem }
