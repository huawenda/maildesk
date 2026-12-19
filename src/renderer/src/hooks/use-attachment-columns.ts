import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react"
import {
  COL_MIN,
  COL_ORDER,
  COLS_KEY,
  DEFAULT_COLS,
  NAME_MIN,
  ROW_CHROME,
  normalizeCols,
  sumCols,
  type AttachmentCols
} from "@/lib/attachment-columns"

function readStoredCols(): AttachmentCols {
  try {
    const raw = window.localStorage.getItem(COLS_KEY)
    if (!raw) return DEFAULT_COLS
    return normalizeCols(JSON.parse(raw) as Partial<AttachmentCols>)
  } catch {
    return DEFAULT_COLS
  }
}

/**
 * 附件管理页列宽：表头与行共用，拖动分隔线时宽度只在分界线两侧两列之间转移。
 * 窗口变窄时从右往左收固定列，保证文件名列还留得下 NAME_MIN。
 */
export function useAttachmentColumns() {
  const [colsState, setCols] = useState<AttachmentCols>(readStoredCols)
  const cols = normalizeCols(colsState)
  const colsRef = useRef(cols)
  colsRef.current = cols
  const headerRef = useRef<HTMLDivElement>(null)
  const [resizingCol, setResizingCol] = useState<keyof AttachmentCols | null>(null)

  /**
   * 拖动 key 列左侧的分界线：宽度在它与左邻列之间转移——key 变宽多少，左邻就窄多少。
   * 其余列（含文件名）完全不动，分界线严格跟着鼠标；左邻是文件名列时，
   * 文件名由剩余空间反推，所以只需要改 key 自己。
   */
  const startColResize = useCallback((key: keyof AttachmentCols, event: ReactPointerEvent<HTMLElement>) => {
    event.preventDefault()
    event.stopPropagation()
    const index = COL_ORDER.indexOf(key)
    const leftKey = index > 0 ? COL_ORDER[index - 1] : null
    const available = (headerRef.current?.clientWidth ?? 0) - ROW_CHROME
    const start = { ...colsRef.current }
    const leftWidth = leftKey ? start[leftKey] : Math.max(NAME_MIN, available - sumCols(start))
    const minLeft = leftKey ? COL_MIN[leftKey] : NAME_MIN
    const drag = {
      startX: event.clientX,
      start,
      leftKey,
      leftWidth,
      // 鼠标左移为正：右列最多涨到左邻只剩最小值，最多缩到自己最小值
      growMax: Math.max(0, leftWidth - minLeft),
      shrinkMax: Math.max(0, start[key] - COL_MIN[key])
    }
    setResizingCol(key)
    const onMove = (move: PointerEvent) => {
      const delta = Math.max(-drag.shrinkMax, Math.min(drag.growMax, drag.startX - move.clientX))
      const updated = { ...drag.start, [key]: drag.start[key] + delta }
      if (drag.leftKey) updated[drag.leftKey] = drag.leftWidth - delta
      // 拖拽期间以 ref 为准，pointerup 紧跟 move 时不会把旧值写回本地
      colsRef.current = updated
      setCols(updated)
    }
    const onEnd = () => {
      setResizingCol(null)
      window.localStorage.setItem(COLS_KEY, JSON.stringify(colsRef.current))
      window.removeEventListener("pointermove", onMove)
      window.removeEventListener("pointerup", onEnd)
      window.removeEventListener("pointercancel", onEnd)
    }
    window.addEventListener("pointermove", onMove)
    window.addEventListener("pointerup", onEnd)
    window.addEventListener("pointercancel", onEnd)
  }, [])

  useEffect(() => {
    const element = headerRef.current
    if (!element) return
    const clampToWidth = () => {
      const available = element.clientWidth - ROW_CHROME
      if (available <= 0) return
      setCols((current) => {
        const base = normalizeCols(current)
        let overflow = sumCols(base) - (available - NAME_MIN)
        if (overflow <= 0) return base
        const next = { ...base }
        for (let i = COL_ORDER.length - 1; i >= 0 && overflow > 0; i -= 1) {
          const item = COL_ORDER[i]
          const cut = Math.min(next[item] - COL_MIN[item], overflow)
          next[item] -= cut
          overflow -= cut
        }
        return overflow <= 0 ? next : base
      })
    }
    clampToWidth()
    const observer = new ResizeObserver(clampToWidth)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const resetCol = useCallback((key: keyof AttachmentCols) => {
    setCols((current) => {
      const next = { ...normalizeCols(current), [key]: DEFAULT_COLS[key] }
      window.localStorage.setItem(COLS_KEY, JSON.stringify(next))
      return next
    })
  }, [])

  return { cols, headerRef, resizingCol, startColResize, resetCol }
}
