import { useRef } from "react"
import { useVirtualizer } from "@tanstack/react-virtual"
import { makeStyles, mergeClasses, tokens } from "@fluentui/react-components"
import { StarFilled, AttachRegular } from "@fluentui/react-icons"
import type { MockMessage } from "../../data/types"
import { LIST_HEADER_HEIGHT, ROW_HEIGHT_STANDARD } from "../../layout"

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
  }
})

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
  const virtualizer = useVirtualizer({
    count: messages.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT_STANDARD,
    overscan: 12
  })
  const selectedSet = new Set(selectedIds)

  return (
    <section className={styles.root}>
      <div className={styles.header}>
        <span />
        <span>发件人 · 主题</span>
        <span style={{ textAlign: "right" }}>时间</span>
        <span style={{ textAlign: "right" }}>大小</span>
      </div>
      <div ref={scrollRef} className={styles.list} role="listbox" aria-label="邮件列表">
        {messages.length === 0 ? (
          <div className={styles.empty}>这个文件夹还没有邮件</div>
        ) : (
          <div className={styles.inner} style={{ height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map((virtualRow) => {
              const message = messages[virtualRow.index]
              if (!message) return null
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
                    className={mergeClasses(styles.row, selected && styles.selected)}
                    onClick={(event) => onSelect(message.id, event.ctrlKey || event.metaKey, event.shiftKey)}
                    onDoubleClick={() => onOpenTab(message.id)}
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
                        {message.attachments > 0 ? (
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
