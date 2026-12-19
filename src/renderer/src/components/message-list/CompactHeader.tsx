import type { PointerEvent as ReactPointerEvent, RefObject } from "react"
import { CaretDown, CaretUp, Paperclip } from "@phosphor-icons/react"
import { Tip } from "@/components/ui/tooltip"
import { COL_ATTACH, COL_STATUS, type CompactCols } from "@/lib/message-list-cols"
import { cn } from "@/lib/utils"

/** 列分隔线上的拖拽把手：双击恢复该列默认宽度 */
function ColHandle({
  label,
  active,
  onStart,
  onReset
}: {
  label: string
  active: boolean
  onStart: (event: ReactPointerEvent<HTMLElement>) => void
  onReset: () => void
}) {
  return (
    <Tip label={`拖动调整「${label}」列宽，双击恢复默认`}>
      <span
        role="separator"
        aria-orientation="vertical"
        onPointerDown={onStart}
        onDoubleClick={(event) => {
          event.stopPropagation()
          onReset()
        }}
        className="group/col absolute inset-y-0 -left-[2px] w-[6px] cursor-col-resize touch-none"
      >
        <span
          className={cn(
            // 短线：默认就可见（10px 圆头短线），悬停 / 拖动时变主色
            "absolute left-[1px] top-1/2 h-2.5 w-px -translate-y-1/2 rounded-full bg-mac-grid transition-colors group-hover/col:bg-mac-accent/70",
            active && "bg-mac-accent"
          )}
        />
      </span>
    </Tip>
  )
}

/**
 * 紧凑视图表头（Foxmail 式表格）：列头固定、不随列表滚动；
 * 列头只在有数据时渲染（刷新时卸载列头会让内容整体上移，表现成闪烁）。
 */
export function CompactHeader({
  headerRef,
  cols,
  gutter,
  resizingCol,
  groupBy,
  groupDir,
  showFolder,
  onStartColResize,
  onResetCol,
  onPickGroup
}: {
  headerRef: RefObject<HTMLDivElement | null>
  cols: CompactCols
  gutter: number
  resizingCol: keyof CompactCols | null
  groupBy: "date" | "size"
  groupDir: "asc" | "desc"
  showFolder: boolean
  onStartColResize: (key: keyof CompactCols, direction: 1 | -1, event: ReactPointerEvent<HTMLElement>) => void
  onResetCol: (key: keyof CompactCols) => void
  onPickGroup: (key: "date" | "size") => void
}) {
  return (
    <div
      ref={headerRef}
      className="flex h-7 shrink-0 items-stretch border-b border-table-line bg-card text-mac-subheadline text-mac-label-secondary"
      style={{ paddingRight: gutter }}
    >
      <span className={cn("relative flex shrink-0 items-center justify-center", COL_STATUS)}>
        <span className="size-[9px] rounded-full bg-muted-foreground/45" />
        {/* 不可拖拽的边界也用短线（2026-12-07 用户要求，全列头统一断线） */}
        <span className="absolute right-0 top-1/2 h-2.5 w-px -translate-y-1/2 rounded-full bg-mac-grid" />
      </span>
      <span className="flex shrink-0 items-center pl-2" style={{ width: cols.sender }}>
        发件人
      </span>
      {/* 可拖拽的分界线用把手上的短线标示（2026-12-07 用户要求），不再画贯通列高的分隔线 */}
      <span className="relative flex min-w-0 flex-1 items-center pl-2">
        <ColHandle
          label="发件人"
          active={resizingCol === "sender"}
          onStart={(event) => onStartColResize("sender", 1, event)}
          onReset={() => onResetCol("sender")}
        />
        <span className="truncate">主题</span>
      </span>
      <span
        className="relative flex shrink-0 items-center justify-end gap-0.5 whitespace-nowrap pr-1.5"
        style={{ width: cols.date }}
      >
        <ColHandle
          label="日期"
          active={resizingCol === "date"}
          onStart={(event) => onStartColResize("date", -1, event)}
          onReset={() => onResetCol("date")}
        />
        <Tip label={groupBy === "date" && groupDir === "desc" ? "按日期升序分组" : "按日期分组"}>
          <button
            type="button"
            onClick={() => onPickGroup("date")}
            className="flex items-center gap-0.5 rounded-sm py-0.5 pl-1 pr-0 transition-colors hover:text-foreground"
          >
            日期
            {groupBy === "date" ? (
              groupDir === "desc" ? (
                <CaretDown className="size-3 opacity-70" />
              ) : (
                <CaretUp className="size-3 opacity-70" />
              )
            ) : null}
          </button>
        </Tip>
      </span>
      <span
        className="relative flex shrink-0 items-center justify-end whitespace-nowrap pr-2"
        style={{ width: cols.size }}
      >
        <ColHandle
          label="大小"
          active={resizingCol === "size"}
          onStart={(event) => onStartColResize("size", -1, event)}
          onReset={() => onResetCol("size")}
        />
        <Tip label={groupBy === "size" && groupDir === "desc" ? "按大小升序分组" : "按大小分组"}>
          <button
            type="button"
            onClick={() => onPickGroup("size")}
            className="flex items-center gap-0.5 rounded-sm py-0.5 pl-1 pr-0 transition-colors hover:text-foreground"
          >
            大小
            {groupBy === "size" ? (
              groupDir === "desc" ? (
                <CaretDown className="size-3 opacity-70" />
              ) : (
                <CaretUp className="size-3 opacity-70" />
              )
            ) : null}
          </button>
        </Tip>
      </span>
      {showFolder ? (
        <span
          className="relative flex shrink-0 items-center justify-end px-2"
          style={{ width: cols.folder }}
        >
          <ColHandle
            label="文件夹"
            active={resizingCol === "folder"}
            onStart={(event) => onStartColResize("folder", -1, event)}
            onReset={() => onResetCol("folder")}
          />
          文件夹
        </span>
      ) : null}
      {/* 附件 / 存档标记列固定在最后一列（2026-12-07 用户要求） */}
      <span className={cn("relative flex shrink-0 items-center justify-center", COL_ATTACH)}>
        <span className="absolute left-0 top-1/2 h-2.5 w-px -translate-y-1/2 rounded-full bg-mac-grid" />
        <Paperclip className="size-3 opacity-70" />
      </span>
    </div>
  )
}
