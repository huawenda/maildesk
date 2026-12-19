import type { PointerEvent as ReactPointerEvent, RefObject } from "react"
import { CaretDown, CaretUp } from "@phosphor-icons/react"
import { Tip } from "@/components/ui/tooltip"
import type { AttachmentSort } from "@/hooks/use-attachments"
import type { AttachmentCols } from "@/lib/attachment-columns"
import { cn } from "@/lib/utils"

/** 列分隔线上的拖拽把手：双击恢复该列默认宽度（与邮件列表表头同一套交互） */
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
            "absolute inset-y-0 left-[1px] w-px bg-transparent transition-colors group-hover/col:bg-mac-accent/70",
            active && "bg-mac-accent"
          )}
        />
      </span>
    </Tip>
  )
}

export function AttachmentsHeader({
  headerRef,
  cols,
  resizingCol,
  sort,
  direction,
  onStartColResize,
  onResetCol,
  onToggleSort
}: {
  headerRef: RefObject<HTMLDivElement | null>
  cols: AttachmentCols
  resizingCol: keyof AttachmentCols | null
  sort: AttachmentSort
  direction: "asc" | "desc"
  onStartColResize: (key: keyof AttachmentCols, event: ReactPointerEvent<HTMLElement>) => void
  onResetCol: (key: keyof AttachmentCols) => void
  onToggleSort: (sort: AttachmentSort) => void
}) {
  return (
    <div
      ref={headerRef}
      className="flex h-7 shrink-0 items-stretch border-b border-mac-grid bg-card px-4 text-mac-subheadline text-mac-label-secondary"
    >
      <button
        type="button"
        onClick={() => onToggleSort("name")}
        className={cn(
          "col-sep flex min-w-0 flex-1 items-center gap-1 pr-2 text-left transition-colors hover:text-mac-label",
          sort === "name" && "font-medium text-mac-label"
        )}
      >
        文件名
        {sort === "name" ? (
          direction === "asc" ? <CaretUp className="size-3" /> : <CaretDown className="size-3" />
        ) : null}
      </button>
      <div
        className="col-sep relative flex shrink-0 items-center justify-end pr-2"
        style={{ width: cols.size }}
      >
        <ColHandle
          label="大小"
          active={resizingCol === "size"}
          onStart={(event) => onStartColResize("size", event)}
          onReset={() => onResetCol("size")}
        />
        <button
          type="button"
          onClick={() => onToggleSort("size")}
          className={cn(
            "flex items-center gap-1 text-right transition-colors hover:text-mac-label",
            sort === "size" && "font-medium text-mac-label"
          )}
        >
          大小
          {sort === "size" ? (
            direction === "asc" ? <CaretUp className="size-3" /> : <CaretDown className="size-3" />
          ) : null}
        </button>
      </div>
      <div className="col-sep relative flex shrink-0 items-center justify-center" style={{ width: cols.status }}>
        <ColHandle
          label="状态"
          active={resizingCol === "status"}
          onStart={(event) => onStartColResize("status", event)}
          onReset={() => onResetCol("status")}
        />
        状态
      </div>
      <div className="col-sep relative flex shrink-0 items-center justify-center" style={{ width: cols.actions }}>
        <ColHandle
          label="操作"
          active={resizingCol === "actions"}
          onStart={(event) => onStartColResize("actions", event)}
          onReset={() => onResetCol("actions")}
        />
        操作
      </div>
      <div
        className="col-sep relative flex min-w-0 shrink-0 items-center pl-2"
        style={{ width: cols.message }}
      >
        <ColHandle
          label="所属邮件"
          active={resizingCol === "message"}
          onStart={(event) => onStartColResize("message", event)}
          onReset={() => onResetCol("message")}
        />
        <span className="truncate">所属邮件</span>
      </div>
      <div
        className="col-sep relative flex min-w-0 shrink-0 items-center pl-2"
        style={{ width: cols.sender }}
      >
        <ColHandle
          label="发件人"
          active={resizingCol === "sender"}
          onStart={(event) => onStartColResize("sender", event)}
          onReset={() => onResetCol("sender")}
        />
        <span className="truncate">发件人</span>
      </div>
      <div className="col-sep relative flex min-w-0 shrink-0 items-center pl-2" style={{ width: cols.folder }}>
        <ColHandle
          label="文件夹"
          active={resizingCol === "folder"}
          onStart={(event) => onStartColResize("folder", event)}
          onReset={() => onResetCol("folder")}
        />
        <span className="truncate">文件夹</span>
      </div>
      <div
        className="relative flex shrink-0 items-center justify-end pl-2"
        style={{ width: cols.time }}
      >
        <ColHandle
          label="时间"
          active={resizingCol === "time"}
          onStart={(event) => onStartColResize("time", event)}
          onReset={() => onResetCol("time")}
        />
        <button
          type="button"
          onClick={() => onToggleSort("time")}
          className={cn(
            "flex items-center gap-1 text-right transition-colors hover:text-mac-label",
            sort === "time" && "font-medium text-mac-label"
          )}
        >
          时间
          {sort === "time" ? (
            direction === "asc" ? <CaretUp className="size-3" /> : <CaretDown className="size-3" />
          ) : null}
        </button>
      </div>
    </div>
  )
}
