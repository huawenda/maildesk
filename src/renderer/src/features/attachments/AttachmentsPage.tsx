import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent
} from "react"
import {
  Badge,
  Button,
  Checkbox,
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
  ArrowDownRegular,
  ArrowUpRegular,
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
  ATTACHMENT_CHECKBOX_WIDTH,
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
  sortButton: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalXS,
    width: "100%",
    padding: 0,
    border: "none",
    backgroundColor: "transparent",
    color: "inherit",
    font: "inherit",
    fontWeight: "inherit",
    textAlign: "left",
    cursor: "pointer",
    ":focus-visible": {
      outline: `2px solid ${tokens.colorStrokeFocus2}`,
      outlineOffset: "2px"
    }
  },
  sortIcon: {
    flexShrink: 0
  },
  checkboxCell: {
    width: `${ATTACHMENT_CHECKBOX_WIDTH}px`,
    padding: `0 ${tokens.spacingHorizontalS}`,
    textAlign: "center"
  },
  checkboxWrap: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center"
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
  rowSelected: {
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
  colName: { width: "25%" },
  colSize: { width: "7%" },
  colStatus: { width: "10%" },
  colSubject: { width: "33%" },
  colFolder: { width: "9%" },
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
  selectionBar: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
    height: `${ATTACHMENT_ROW_HEIGHT}px`,
    padding: `0 ${tokens.spacingHorizontalM}`,
    borderTop: `1px solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorNeutralBackground2,
    flexShrink: 0
  },
  selectionActions: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalXS,
    marginLeft: "auto"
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
type SortKey = "name" | "size" | "status" | "subject" | "folder" | "time"

const statusOrder: Record<MockAttachmentStatus, number> = {
  downloading: 0,
  cached: 1,
  missing: 2
}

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
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [sortKey, setSortKey] = useState<SortKey | null>(null)
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc")
  const [refreshing, setRefreshing] = useState(false)
  const tableRef = useRef<HTMLDivElement>(null)
  const timerRef = useRef<number | null>(null)
  const anchorRef = useRef<number | null>(null)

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

  const rows = useMemo(() => {
    if (!sortKey) return filtered
    const sorted = [...filtered]
    sorted.sort((a, b) => {
      let result = 0
      if (sortKey === "name") result = a.name.localeCompare(b.name, "zh")
      else if (sortKey === "size") result = parseFloat(a.size) - parseFloat(b.size)
      else if (sortKey === "status") result = statusOrder[a.status] - statusOrder[b.status]
      else if (sortKey === "subject") result = a.subject.localeCompare(b.subject, "zh")
      else if (sortKey === "folder") result = a.folderLabel.localeCompare(b.folderLabel, "zh")
      else if (sortKey === "time") result = Date.parse(a.time) - Date.parse(b.time)
      return sortDir === "asc" ? result : -result
    })
    return sorted
  }, [filtered, sortKey, sortDir])

  const activeRowId = rows.some((attachment) => attachment.id === activeId)
    ? activeId
    : (rows[0]?.id ?? null)
  const hasFilters = Boolean(query.trim()) || type !== "all" || status !== "all"
  const allSelected = rows.length > 0 && rows.every((attachment) => selectedIds.has(attachment.id))
  const someSelected = rows.some((attachment) => selectedIds.has(attachment.id))

  const focusRow = (id: string) => {
    requestAnimationFrame(() => {
      tableRef.current
        ?.querySelector<HTMLElement>(`[data-attachment-id="${id}"]`)
        ?.focus()
    })
  }

  const moveTo = (index: number) => {
    const target = rows[index]
    if (!target) return
    setActiveId(target.id)
    focusRow(target.id)
  }

  const toggleSelected = (id: string) => {
    setSelectedIds((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const selectRange = (from: number, to: number) => {
    const [start, end] = from < to ? [from, to] : [to, from]
    setSelectedIds(new Set(rows.slice(start, end + 1).map((attachment) => attachment.id)))
  }

  const handleRowClick = (event: ReactMouseEvent<HTMLTableRowElement>, index: number) => {
    const attachment = rows[index]
    if (!attachment) return
    if (event.shiftKey && anchorRef.current !== null) {
      selectRange(anchorRef.current, index)
    } else if (event.ctrlKey || event.metaKey) {
      toggleSelected(attachment.id)
      anchorRef.current = index
    } else {
      setActiveId(attachment.id)
      anchorRef.current = index
    }
  }

  const onRowKeyDown = (event: ReactKeyboardEvent<HTMLTableRowElement>, index: number) => {
    if (event.target !== event.currentTarget) return
    if (event.altKey || event.ctrlKey || event.metaKey) return
    let next: number | null = null
    if (event.key === "ArrowDown") next = Math.min(rows.length - 1, index + 1)
    else if (event.key === "ArrowUp") next = Math.max(0, index - 1)
    else if (event.key === "Home") next = 0
    else if (event.key === "End") next = rows.length - 1
    else if (event.key === " ") {
      event.preventDefault()
      const target = rows[index]
      if (target) toggleSelected(target.id)
      return
    } else if (event.key === "Enter") {
      event.preventDefault()
      const target = rows[index]
      if (target) onOpenMail(target.messageId)
      return
    }
    if (next === null) return
    event.preventDefault()
    moveTo(next)
  }

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) setSortDir((dir) => (dir === "asc" ? "desc" : "asc"))
    else {
      setSortKey(key)
      setSortDir("asc")
    }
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

  const saveSelected = () => {
    if (selectedIds.size === 0) return
    onNotify("已另存为", `${selectedIds.size} 个附件（演示，不会写入磁盘）。`)
    setSelectedIds(new Set())
  }

  const sortHeader = (key: SortKey, label: string, className: string) => (
    <TableHeaderCell
      className={mergeClasses(styles.headerCell, className)}
      aria-sort={
        sortKey === key ? (sortDir === "asc" ? "ascending" : "descending") : "none"
      }
    >
      <button type="button" className={styles.sortButton} onClick={() => toggleSort(key)}>
        {label}
        {sortKey === key ? (
          sortDir === "asc" ? (
            <ArrowUpRegular fontSize={12} className={styles.sortIcon} />
          ) : (
            <ArrowDownRegular fontSize={12} className={styles.sortIcon} />
          )
        ) : null}
      </button>
    </TableHeaderCell>
  )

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
              <TableHeaderCell className={mergeClasses(styles.headerCell, styles.checkboxCell)}>
                <div className={styles.checkboxWrap}>
                  <Checkbox
                    checked={allSelected ? true : someSelected ? "mixed" : false}
                    onChange={(_, data) => {
                      setSelectedIds(
                        data.checked === true
                          ? new Set(rows.map((attachment) => attachment.id))
                          : new Set()
                      )
                    }}
                    aria-label="全选当前附件"
                  />
                </div>
              </TableHeaderCell>
              {sortHeader("name", "文件名", styles.colName)}
              {sortHeader("size", "大小", styles.colSize)}
              {sortHeader("status", "状态", styles.colStatus)}
              {sortHeader("subject", "所属邮件", styles.colSubject)}
              {sortHeader("folder", "文件夹", styles.colFolder)}
              {sortHeader("time", "时间", styles.colTime)}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((attachment, index) => {
              const Icon = kindIcons[attachment.kind]
              const active = attachment.id === activeRowId
              const selected = selectedIds.has(attachment.id)
              return (
                <TableRow
                  key={attachment.id}
                  data-attachment-id={attachment.id}
                  tabIndex={active ? 0 : -1}
                  aria-selected={selected}
                  aria-label={`${attachment.name}，${statusLabels[attachment.status]}，${attachment.subject}`}
                  className={mergeClasses(
                    styles.row,
                    active && styles.rowActive,
                    selected && styles.rowSelected
                  )}
                  onClick={(event) => handleRowClick(event, index)}
                  onDoubleClick={() => onOpenMail(attachment.messageId)}
                  onKeyDown={(event) => onRowKeyDown(event, index)}
                >
                  <TableCell className={mergeClasses(styles.cell, styles.checkboxCell)}>
                    <div className={styles.checkboxWrap}>
                      <Checkbox
                        checked={selected}
                        onClick={(event) => event.stopPropagation()}
                        onChange={() => {
                          toggleSelected(attachment.id)
                          anchorRef.current = index
                        }}
                        aria-label={`选择 ${attachment.name}`}
                      />
                    </div>
                  </TableCell>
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

      {selectedIds.size > 0 ? (
        <div className={styles.selectionBar}>
          <Text size={200}>已选择 {selectedIds.size} 项</Text>
          <div className={styles.selectionActions}>
            <Button size="small" appearance="primary" onClick={saveSelected}>
              另存为（演示）
            </Button>
            <Button
              size="small"
              appearance="subtle"
              onClick={() => setSelectedIds(new Set())}
            >
              清除选择
            </Button>
          </div>
        </div>
      ) : null}

      <div className={styles.footer}>
        已显示 {filtered.length} / {attachments.length}
      </div>
    </section>
  )
}
