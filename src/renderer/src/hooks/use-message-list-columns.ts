import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject
} from "react"
import {
  COL_FIXED,
  COL_MIN,
  COLS_KEY,
  DEFAULT_COLS,
  SUBJECT_MIN,
  fitsWeekdayDate,
  readCompactCols,
  type CompactCols
} from "@/lib/message-list-cols"

/**
 * 紧凑视图列宽：发件人 / 日期 / 大小 / 文件夹（搜索时）可拖动列分隔线调整，双击恢复默认。
 * 列头在滚动容器之外，自己让出滚动条宽度（gutter），否则星标列会比数据行右移十几像素。
 */
export function useMessageListColumns({
  compact,
  width,
  messageCount,
  searching,
  scrollRef
}: {
  compact: boolean
  width: number
  messageCount: number
  searching: boolean
  scrollRef: RefObject<HTMLDivElement | null>
}) {
  const [cols, setCols] = useState<CompactCols>(readCompactCols)
  const colsRef = useRef(cols)
  colsRef.current = cols
  // 日期列拖宽到放得下时，日期格式自动带上「(周X)」
  const dateWithWeekday = useMemo(() => fitsWeekdayDate(cols.date - 6), [cols.date])
  const headerRef = useRef<HTMLDivElement>(null)
  // 列头在滚动容器之外，必须自己让出滚动条宽度，否则星标列会比数据行右移十几像素
  const [gutter, setGutter] = useState(0)
  const [resizingCol, setResizingCol] = useState<keyof CompactCols | null>(null)
  const colDragRef = useRef<{ startX: number; start: number; max: number } | null>(null)

  // 分隔线跟着鼠标走：把手在列名左侧时向左拖加宽（direction = -1），在列名右侧时向右拖加宽（direction = 1）
  const startColResize = useCallback(
    (key: keyof CompactCols, direction: 1 | -1, event: ReactPointerEvent<HTMLElement>) => {
      event.preventDefault()
      event.stopPropagation()
      const available = (headerRef.current?.clientWidth ?? 0) - gutter
      // 文件夹列只在搜索时存在，算占用时不能凭空保留它的最小宽度
      const resizable = (Object.keys(COL_MIN) as (keyof CompactCols)[]).filter(
        (item) => item !== "folder" || searching
      )
      const others = resizable
        .filter((item) => item !== key)
        .reduce((total, item) => total + cols[item], 0)
      // 拖到主题列只剩 SUBJECT_MIN 就停，避免把主题挤没
      const max = Math.max(COL_MIN[key], available - COL_FIXED - SUBJECT_MIN - others)
      colDragRef.current = { startX: event.clientX, start: cols[key], max }
      setResizingCol(key)
      // 监听挂在 window 上而不是等 effect：指针离开那 6px 把手后仍能继续拖
      const onMove = (move: PointerEvent) => {
        const drag = colDragRef.current
        if (!drag) return
        const next = Math.min(
          drag.max,
          Math.max(COL_MIN[key], drag.start + direction * (move.clientX - drag.startX))
        )
        // 拖拽期间以 ref 为准：pointerup 紧跟着 move 时 state 还没提交，直接存本地会写回旧值
        const updated = { ...colsRef.current, [key]: next }
        colsRef.current = updated
        setCols(updated)
      }
      const onEnd = () => {
        colDragRef.current = null
        setResizingCol(null)
        window.localStorage.setItem(COLS_KEY, JSON.stringify(colsRef.current))
        window.removeEventListener("pointermove", onMove)
        window.removeEventListener("pointerup", onEnd)
        window.removeEventListener("pointercancel", onEnd)
      }
      window.addEventListener("pointermove", onMove)
      window.addEventListener("pointerup", onEnd)
      window.addEventListener("pointercancel", onEnd)
    },
    [gutter, searching, cols]
  )

  useEffect(() => {
    if (!compact) return
    const element = scrollRef.current
    if (!element) return
    setGutter(element.offsetWidth - element.clientWidth)
  }, [compact, width, messageCount, scrollRef])

  // 列表整体被拖窄时同步收一收固定列，保证主题列还有 SUBJECT_MIN 可用
  useEffect(() => {
    if (!compact) return
    const available = (headerRef.current?.clientWidth ?? 0) - gutter
    if (!available) return
    const room = available - COL_FIXED - SUBJECT_MIN
    setCols((current) => {
      let extra =
        current.sender + current.date + current.size + (searching ? current.folder : 0) - room
      if (extra <= 0) return current
      const next = { ...current }
      const shrinkOrder = (Object.keys(COL_MIN) as (keyof CompactCols)[]).filter(
        (item) => item !== "folder" || searching
      )
      for (const key of shrinkOrder) {
        const cut = Math.min(next[key] - COL_MIN[key], extra)
        next[key] -= cut
        extra -= cut
        if (extra <= 0) break
      }
      return extra <= 0 ? next : current
    })
  }, [compact, width, gutter, searching])

  const resetCol = useCallback((key: keyof CompactCols) => {
    setCols((current) => {
      const next = { ...current, [key]: DEFAULT_COLS[key] }
      window.localStorage.setItem(COLS_KEY, JSON.stringify(next))
      return next
    })
  }, [])

  return { cols, headerRef, gutter, resizingCol, dateWithWeekday, startColResize, resetCol }
}
