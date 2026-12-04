import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react"
import {
  Badge,
  Button,
  Dropdown,
  Input,
  Option,
  Spinner,
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  Text,
  makeStyles,
  mergeClasses,
  tokens
} from "@fluentui/react-components"
import {
  ArrowClockwiseRegular,
  AttachRegular,
  DocumentPdfRegular,
  DocumentRegular,
  DocumentTableRegular,
  DocumentTextRegular,
  FolderZipRegular,
  ImageRegular,
  SearchRegular
} from "@fluentui/react-icons"
import type {
  MockAttachmentRecord,
  MockAttachmentRowKind,
  MockAttachmentStatus
} from "../../data/types"
import {
  ATTACHMENT_FILTER_WIDTH,
  ATTACHMENT_ROW_HEIGHT,
  LIST_HEADER_HEIGHT,
  TABBAR_HEIGHT
} from "../../layout"

const useStyles = makeStyles({
  root: {
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
    minHeight: 0,
    height: "100%",
    backgroundColor: tokens.colorNeutralBackground1
  },
  toolbar: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
    height: `${TABBAR_HEIGHT}px`,
    padding: `0 ${tokens.spacingHorizontalM}`,
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorNeutralBackground2,
    flexShrink: 0
  },
  search: {
    flex: 1,
    minWidth: 0
  },
  filter: {
    width: `${ATTACHMENT_FILTER_WIDTH}px`,
    flexShrink: 0
  },
  tableWrap: {
    display: "flex",
    flexDirection: "column",
    flex: 1,
    minHeight: 0,
    overflow: "auto"
  },
  table: {
    width: "100%",
    tableLayout: "fixed",
    flexShrink: 0,
    // Chrome 下 border-collapse: collapse 会让 th 的 position: sticky 失效
    borderCollapse: "separate",
    borderSpacing: 0
  },
  headerCell: {
    position: "sticky",
    top: 0,
    zIndex: 1,
    height: `${LIST_HEADER_HEIGHT}px`,
    padding: `0 ${tokens.spacingHorizontalM}`,
    fontSize: tokens.fontSizeBase100,
    fontWeight: tokens.fontWeightSemibold,
    color: tokens.colorNeutralForeground3,
    backgroundColor: tokens.colorNeutralBackground2,
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
    whiteSpace: "nowrap"
  },
  cell: {
    height: `${ATTACHMENT_ROW_HEIGHT}px`,
    padding: `0 ${tokens.spacingHorizontalM}`,
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
    fontSize: tokens.fontSizeBase200,
    color: tokens.colorNeutralForeground1,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap"
  },
  mutedCell: {
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase100,
    fontVariantNumeric: "tabular-nums"
  },
  row: {
    cursor: "default",
    ":hover": { backgroundColor: tokens.colorNeutralBackground1Hover },
    ":focus-visible": {
      outline: `2px solid ${tokens.colorStrokeFocus2}`,
      outlineOffset: "-2px"
    }
  },
  rowActive: {
    backgroundColor: tokens.colorNeutralBackground1Selected,
    ":hover": { backgroundColor: tokens.colorNeutralBackground1Selected }
  },
  nameCell: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
    overflow: "hidden"
  },
  nameText: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap"
  },
  kindIcon: {
    flexShrink: 0,
    color: tokens.colorNeutralForeground3
  },
  colName: { width: "28%" },
  colSize: { width: "8%" },
  colStatus: { width: "11%" },
  colSubject: { width: "27%" },
  colFolder: { width: "10%" },
  colTime: { width: "16%" },
  footer: {
    display: "flex",
    alignItems: "center",
    height: `${LIST_HEADER_HEIGHT}px`,
    padding: `0 ${tokens.spacingHorizontalM}`,
    borderTop: `1px solid ${tokens.colorNeutralStroke2}`,
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase100,
    backgroundColor: tokens.colorNeutralBackground1,
    flexShrink: 0
  },
  empty: {
    display: "flex",
    flex: 1,
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: tokens.spacingVerticalM,
    padding: tokens.spacingVerticalXXL,
    color: tokens.colorNeutralForeground3
  }
})

const kindIcons: Record<MockAttachmentRowKind, typeof DocumentRegular> = {
  pdf: DocumentPdfRegular,
  image: ImageRegular,
  sheet: DocumentTableRegular,
  doc: DocumentTextRegular,
  archive: FolderZipRegular,
  file: DocumentRegular
}

const kindLabels: Record<MockAttachmentRowKind, string> = {
  pdf: "PDF",
  image: "图片",
  sheet: "表格",
  doc: "文档",
  archive: "压缩包",
  file: "其他"
}

const statusLabels: Record<MockAttachmentStatus, string> = {
  cached: "已缓存",
  missing: "未缓存",
  downloading: "下载中"
}

type TypeFilter = "all" | MockAttachmentRowKind
type StatusFilter = "all" | MockAttachmentStatus

export function AttachmentsPage({
  attachments,
  onOpenMail,
  onNotify
}: {
  attachments: MockAttachmentRecord[]
  onOpenMail: (messageId: string) => void
  onNotify: (title: string, body: string) => void
}) {
  const styles = useStyles()
  const [query, setQuery] = useState("")
  const [type, setType] = useState<TypeFilter>("all")
  const [status, setStatus] = useState<StatusFilter>("all")
  const [activeId, setActiveId] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const tableRef = useRef<HTMLDivElement>(null)
  const timerRef = useRef<number | null>(null)

  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    },
    []
  )

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return attachments.filter((attachment) => {
      if (type !== "all" && attachment.kind !== type) return false
      if (status !== "all" && attachment.status !== status) return false
      if (!needle) return true
      return [attachment.name, attachment.subject, attachment.from]
        .join(" ")
        .toLowerCase()
        .includes(needle)
    })
  }, [attachments, query, type, status])

  const activeRowId = filtered.some((attachment) => attachment.id === activeId)
    ? activeId
    : (filtered[0]?.id ?? null)
  const hasFilters = Boolean(query.trim()) || type !== "all" || status !== "all"

  const focusRow = (id: string) => {
    requestAnimationFrame(() => {
      tableRef.current
        ?.querySelector<HTMLElement>(`[data-attachment-id="${id}"]`)
        ?.focus()
    })
  }

  const moveTo = (index: number) => {
    const target = filtered[index]
    if (!target) return
    setActiveId(target.id)
    focusRow(target.id)
  }

  const onRowKeyDown = (event: ReactKeyboardEvent<HTMLTableRowElement>, index: number) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return
    let next: number | null = null
    if (event.key === "ArrowDown") next = Math.min(filtered.length - 1, index + 1)
    else if (event.key === "ArrowUp") next = Math.max(0, index - 1)
    else if (event.key === "Home") next = 0
    else if (event.key === "End") next = filtered.length - 1
    else if (event.key === "Enter") {
      event.preventDefault()
      const target = filtered[index]
      if (target) onOpenMail(target.messageId)
      return
    }
    if (next === null) return
    event.preventDefault()
    moveTo(next)
  }

  const refresh = () => {
    if (refreshing) return
    setRefreshing(true)
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null
      setRefreshing(false)
      onNotify("附件列表已刷新", "演示数据，不会重新扫描本地缓存。")
    }, 900)
  }

  const clearFilters = () => {
    setQuery("")
    setType("all")
    setStatus("all")
  }

  return (
    <section className={styles.root}>
      <div className={styles.toolbar}>
        <Input
          className={styles.search}
          value={query}
          placeholder="搜索文件名 / 主题 / 发件人"
          aria-label="搜索附件"
          contentBefore={<SearchRegular />}
          onChange={(_, data) => setQuery(data.value)}
        />
        <Dropdown
          className={styles.filter}
          aria-label="按类型筛选"
          value={type === "all" ? "全部类型" : kindLabels[type]}
          selectedOptions={[type]}
          onOptionSelect={(_, data) => setType(data.optionValue as TypeFilter)}
        >
          <Option value="all" text="全部类型">
            全部类型
          </Option>
          {(Object.keys(kindLabels) as MockAttachmentRowKind[]).map((kind) => (
            <Option key={kind} value={kind} text={kindLabels[kind]}>
              {kindLabels[kind]}
            </Option>
          ))}
        </Dropdown>
        <Dropdown
          className={styles.filter}
          aria-label="按状态筛选"
          value={status === "all" ? "全部状态" : statusLabels[status]}
          selectedOptions={[status]}
          onOptionSelect={(_, data) => setStatus(data.optionValue as StatusFilter)}
        >
          <Option value="all" text="全部状态">
            全部状态
          </Option>
          {(Object.keys(statusLabels) as MockAttachmentStatus[]).map((value) => (
            <Option key={value} value={value} text={statusLabels[value]}>
              {statusLabels[value]}
            </Option>
          ))}
        </Dropdown>
        <Button
          appearance="subtle"
          aria-label="刷新附件列表"
          title="刷新"
          icon={refreshing ? <Spinner size="extra-tiny" /> : <ArrowClockwiseRegular />}
          disabled={refreshing}
          onClick={refresh}
        />
      </div>

      <div className={styles.tableWrap} ref={tableRef}>
        <Table size="small" className={styles.table} aria-label="附件列表">
          <TableHeader>
            <TableRow>
              <TableHeaderCell className={mergeClasses(styles.headerCell, styles.colName)}>
                文件名
              </TableHeaderCell>
              <TableHeaderCell className={mergeClasses(styles.headerCell, styles.colSize)}>
                大小
              </TableHeaderCell>
              <TableHeaderCell className={mergeClasses(styles.headerCell, styles.colStatus)}>
                状态
              </TableHeaderCell>
              <TableHeaderCell className={mergeClasses(styles.headerCell, styles.colSubject)}>
                所属邮件
              </TableHeaderCell>
              <TableHeaderCell className={mergeClasses(styles.headerCell, styles.colFolder)}>
                文件夹
              </TableHeaderCell>
              <TableHeaderCell className={mergeClasses(styles.headerCell, styles.colTime)}>
                时间
              </TableHeaderCell>
            </TableRow>
          </TableHeader>
          <TableBody>
            {filtered.map((attachment, index) => {
              const Icon = kindIcons[attachment.kind]
              const active = attachment.id === activeRowId
              return (
                <TableRow
                  key={attachment.id}
                  data-attachment-id={attachment.id}
                  tabIndex={active ? 0 : -1}
                  aria-selected={active}
                  aria-label={`${attachment.name}，${statusLabels[attachment.status]}，${attachment.subject}`}
                  className={mergeClasses(styles.row, active && styles.rowActive)}
                  onClick={() => setActiveId(attachment.id)}
                  onDoubleClick={() => onOpenMail(attachment.messageId)}
                  onKeyDown={(event) => onRowKeyDown(event, index)}
                >
                  <TableCell className={mergeClasses(styles.cell, styles.colName)}>
                    <span className={styles.nameCell}>
                      <Icon fontSize={16} className={styles.kindIcon} />
                      <span className={styles.nameText} title={attachment.name}>
                        {attachment.name}
                      </span>
                    </span>
                  </TableCell>
                  <TableCell className={mergeClasses(styles.cell, styles.mutedCell, styles.colSize)}>
                    {attachment.size}
                  </TableCell>
                  <TableCell className={mergeClasses(styles.cell, styles.colStatus)}>
                    <Badge
                      size="small"
                      appearance="tint"
                      color={
                        attachment.status === "cached"
                          ? "success"
                          : attachment.status === "downloading"
                            ? "brand"
                            : "subtle"
                      }
                    >
                      {statusLabels[attachment.status]}
                      {attachment.status === "downloading" && attachment.progress
                        ? ` ${attachment.progress}%`
                        : ""}
                    </Badge>
                  </TableCell>
                  <TableCell className={mergeClasses(styles.cell, styles.colSubject)}>
                    <span title={attachment.subject}>{attachment.subject}</span>
                  </TableCell>
                  <TableCell className={mergeClasses(styles.cell, styles.mutedCell, styles.colFolder)}>
                    {attachment.folderLabel}
                  </TableCell>
                  <TableCell className={mergeClasses(styles.cell, styles.mutedCell, styles.colTime)}>
                    {attachment.time}
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>

        {filtered.length === 0 ? (
          <div className={styles.empty}>
            <AttachRegular fontSize={32} />
            <Text size={300}>
              {attachments.length === 0 ? "这个邮箱还没有附件" : "没有匹配的附件"}
            </Text>
            {hasFilters ? (
              <Button appearance="secondary" onClick={clearFilters}>
                清除筛选
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className={styles.footer}>
        已显示 {filtered.length} / {attachments.length}
      </div>
    </section>
  )
}
