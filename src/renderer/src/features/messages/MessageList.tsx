import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type UIEvent as ReactUIEvent
} from "react"
import { useVirtualizer } from "@tanstack/react-virtual"
import { makeStyles, mergeClasses, tokens } from "@fluentui/react-components"
import { StarFilled, AttachRegular } from "@fluentui/react-icons"
import type { MockMessage } from "../../data/types"
import { LIST_HEADER_HEIGHT, ROW_HEIGHT_STANDARD } from "../../layout"
import { groupMessages } from "./grouping"

const useStyles = makeStyles({
  root: {
    display: "flex",
    flexDirection: "column",
    width: "100%",
    minHeight: 0,
    height: "100%",
    backgroundColor: tokens.colorNeutralBackground1,
    borderRight: `1px solid ${tokens.colorNeutralStroke2}`
  },
  header: {
    display: "grid",
    gridTemplateColumns: "16px minmax(0, 1fr) 64px 52px",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
    height: `${LIST_HEADER_HEIGHT}px`,
    padding: `0 ${tokens.spacingHorizontalM}`,
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase100,
    fontWeight: tokens.fontWeightSemibold,
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorNeutralBackground2
  },
  list: {
    minHeight: 0,
    overflowY: "auto",
    overflowX: "hidden"
  },
  inner: {
    position: "relative",
    width: "100%"
  },
  rowSlot: {
    position: "absolute",
    left: 0,
    right: 0
  },
  row: {
    display: "grid",
    gridTemplateColumns: "16px minmax(0, 1fr) 64px 52px",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
    width: "100%",
    height: `${ROW_HEIGHT_STANDARD}px`,
    padding: `0 ${tokens.spacingHorizontalM}`,
    border: "none",
    backgroundColor: "transparent",
    color: tokens.colorNeutralForeground1,
    fontFamily: tokens.fontFamilyBase,
    textAlign: "left",
    cursor: "pointer",
    ":hover": { backgroundColor: tokens.colorNeutralBackground1Hover },
    ":focus-visible": {
      outline: `2px solid ${tokens.colorStrokeFocus2}`,
      outlineOffset: "-2px"
    }
  },
  selected: {
    backgroundColor: tokens.colorNeutralBackground1Selected,
    ":hover": { backgroundColor: tokens.colorNeutralBackground1Selected }
  },
  unreadDot: {
    width: "6px",
    height: "6px",
    borderRadius: tokens.borderRadiusCircular,
    backgroundColor: tokens.colorBrandBackground,
    justifySelf: "center"
  },
  dotPlaceholder: { width: "6px" },
  content: {
    display: "flex",
    minWidth: 0,
    flexDirection: "column",
    gap: "1px"
  },
  line: {
    display: "flex",
    minWidth: 0,
    alignItems: "center",
    gap: tokens.spacingHorizontalXS,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis"
  },
  from: {
    fontWeight: tokens.fontWeightSemibold,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap"
  },
  unreadFrom: { fontWeight: tokens.fontWeightBold },
  subject: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap"
  },
  snippet: {
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase100,
    lineHeight: tokens.lineHeightBase100,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap"
  },
  time: {
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase100,
    textAlign: "right",
    fontVariantNumeric: "tabular-nums"
  },
  size: {
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase100,
    textAlign: "right",
    fontVariantNumeric: "tabular-nums"
  },
  star: {
    color: tokens.colorPaletteMarigoldForeground2,
    flexShrink: 0
  },
  attachment: {
    color: tokens.colorNeutralForeground3,
    flexShrink: 0
  },
  empty: {
    display: "flex",
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase200
  },
  groupRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    height: `${LIST_HEADER_HEIGHT}px`,
    padding: `0 ${tokens.spacingHorizontalM}`,
    backgroundColor: tokens.colorNeutralBackground2,
    borderTop: `1px solid ${tokens.colorNeutralStroke2}`,
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
    color: tokens.colorNeutralForeground2,
    fontSize: tokens.fontSizeBase100,
    fontWeight: tokens.fontWeightSemibold
  },
  groupCount: {
    color: tokens.colorNeutralForeground3,
    fontWeight: tokens.fontWeightRegular,
    fontVariantNumeric: "tabular-nums"
  },
  stickyGroup: {
    position: "sticky",
    top: 0,
    zIndex: 2,
    // 负 margin 抵消自身高度，出现 / 消失时不会改变滚动内容的总高度
    marginBottom: `-${LIST_HEADER_HEIGHT}px`
  }
})

type ListRow =
  | { kind: "group"; key: string; label: string; count: number }
  | { kind: "message"; message: MockMessage }

export function MessageList({
  messages,
  selectedId,
  selectedIds,
  onSelect,
  onOpenTab
}: {
  messages: MockMessage[]
  selectedId: string | null
  selectedIds: string[]
  onSelect: (id: string, additive: boolean, range: boolean) => void
  onOpenTab: (id: string) => void
}) {
  const styles = useStyles()
  const scrollRef = useRef<HTMLDivElement>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const scrollRaf = useRef(0)
  const pendingScrollTop = useRef(0)

  useEffect(
    () => () => {
      if (scrollRaf.current) cancelAnimationFrame(scrollRaf.current)
    },
    []
  )

  const onScroll = (event: ReactUIEvent<HTMLDivElement>) => {
    pendingScrollTop.current = event.currentTarget.scrollTop
    if (scrollRaf.current) return
    scrollRaf.current = requestAnimationFrame(() => {
      scrollRaf.current = 0
      setScrollTop(pendingScrollTop.current)
    })
  }

  const rows = useMemo(() => {
    const next: ListRow[] = []
    for (const group of groupMessages(messages)) {
      next.push({ kind: "group", key: group.key, label: group.label, count: group.messages.length })
      for (const message of group.messages) next.push({ kind: "message", message })
    }
    return next
  }, [messages])

  const groupRows = useMemo(() => {
    const result: Array<{ key: string; label: string; count: number; start: number }> = []
    let offset = 0
    for (const row of rows) {
      const height = row.kind === "group" ? LIST_HEADER_HEIGHT : ROW_HEIGHT_STANDARD
      if (row.kind === "group") {
        result.push({ key: row.key, label: row.label, count: row.count, start: offset })
      }
      offset += height
    }
    return result
  }, [rows])

  let stickyGroup: (typeof groupRows)[number] | null = null
  for (const group of groupRows) {
    if (group.start <= scrollTop) stickyGroup = group
    else break
  }
  const showStickyGroup = stickyGroup !== null && scrollTop > stickyGroup.start

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) =>
      rows[index]?.kind === "group" ? LIST_HEADER_HEIGHT : ROW_HEIGHT_STANDARD,
    overscan: 12
  })
  const selectedSet = new Set(selectedIds)
  // 漫游 tabIndex：列表整体只占一个 Tab 停靠点，进入后用方向键 / J/K 移动
  const activeRowId = messages.some((message) => message.id === selectedId)
    ? selectedId
    : (rows.find((row) => row.kind === "message")?.message.id ?? null)

  const firstMessageRow = rows.findIndex((row) => row.kind === "message")
  const lastMessageRow = rows.reduce(
    (last, row, index) => (row.kind === "message" ? index : last),
    -1
  )
  const nextMessageRow = (from: number, direction: 1 | -1) => {
    let index = from + direction
    while (index >= 0 && index < rows.length) {
      if (rows[index].kind === "message") return index
      index += direction
    }
    return from
  }

  const focusRow = (index: number) => {
    const row = rows[index]
    if (!row || row.kind !== "message") return
    virtualizer.scrollToIndex(index, { align: "auto" })
    // 虚拟列表下一帧才会渲染目标行，等两帧再聚焦
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        scrollRef.current
          ?.querySelector<HTMLButtonElement>(`[data-message-id="${row.message.id}"]`)
          ?.focus()
      })
    })
  }

  const moveSelection = (index: number) => {
    const row = rows[index]
    if (!row || row.kind !== "message") return
    onSelect(row.message.id, false, false)
    focusRow(index)
  }

  const onRowKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return
    const row = rows[index]
    if (!row || row.kind !== "message") return
    let next: number | null = null
    if (event.key === "ArrowDown" || event.key === "j" || event.key === "J") {
      next = nextMessageRow(index, 1)
    } else if (event.key === "ArrowUp" || event.key === "k" || event.key === "K") {
      next = nextMessageRow(index, -1)
    } else if (event.key === "Home") {
      next = firstMessageRow
    } else if (event.key === "End") {
      next = lastMessageRow
    } else if (event.key === "Enter") {
      event.preventDefault()
      onOpenTab(row.message.id)
      return
    }
    if (next === null) return
    event.preventDefault()
    moveSelection(next)
  }

  return (
    <section className={styles.root}>
      <div className={styles.header}>
        <span />
        <span>发件人 · 主题</span>
        <span style={{ textAlign: "right" }}>时间</span>
        <span style={{ textAlign: "right" }}>大小</span>
      </div>
      <div
        ref={scrollRef}
        className={styles.list}
        role="listbox"
        aria-label={`邮件列表，共 ${messages.length} 封`}
        onScroll={onScroll}
      >
        {showStickyGroup && stickyGroup ? (
          <div className={mergeClasses(styles.groupRow, styles.stickyGroup)} role="presentation">
            <span>{stickyGroup.label}</span>
            <span className={styles.groupCount}>{stickyGroup.count} 封</span>
          </div>
        ) : null}
        {messages.length === 0 ? (
          <div className={styles.empty}>这个文件夹还没有邮件</div>
        ) : (
          <div className={styles.inner} style={{ height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map((virtualRow) => {
              const row = rows[virtualRow.index]
              if (!row) return null
              if (row.kind === "group") {
                return (
                  <div
                    key={`group-${row.key}`}
                    className={styles.rowSlot}
                    style={{ transform: `translateY(${virtualRow.start}px)` }}
                  >
                    <div className={styles.groupRow} role="presentation">
                      <span>{row.label}</span>
                      <span className={styles.groupCount}>{row.count} 封</span>
                    </div>
                  </div>
                )
              }
              const message = row.message
              const selected = selectedSet.has(message.id)
              return (
                <div
                  key={message.id}
                  className={styles.rowSlot}
                  style={{ transform: `translateY(${virtualRow.start}px)` }}
                >
                  <button
                    type="button"
                    role="option"
                    aria-selected={selected}
                    aria-current={message.id === selectedId ? "true" : undefined}
                    data-message-id={message.id}
                    tabIndex={message.id === activeRowId ? 0 : -1}
                    className={mergeClasses(styles.row, selected && styles.selected)}
                    onClick={(event) => onSelect(message.id, event.ctrlKey || event.metaKey, event.shiftKey)}
                    onDoubleClick={() => onOpenTab(message.id)}
                    onKeyDown={(event) => onRowKeyDown(event, virtualRow.index)}
                  >
                    {message.unread ? (
                      <span className={styles.unreadDot} />
                    ) : (
                      <span className={styles.dotPlaceholder} />
                    )}
                    <span className={styles.content}>
                      <span className={styles.line}>
                        <span className={mergeClasses(styles.from, message.unread && styles.unreadFrom)}>
                          {message.from}
                        </span>
                        {message.starred ? <StarFilled fontSize={14} className={styles.star} /> : null}
                        {message.attachments.length > 0 ? (
                          <AttachRegular fontSize={14} className={styles.attachment} />
                        ) : null}
                      </span>
                      <span className={mergeClasses(styles.line, styles.subject)}>{message.subject}</span>
                      <span className={mergeClasses(styles.line, styles.snippet)}>{message.snippet}</span>
                    </span>
                    <span className={styles.time}>{message.time}</span>
                    <span className={styles.size}>{message.size}</span>
                  </button>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </section>
  )
}
