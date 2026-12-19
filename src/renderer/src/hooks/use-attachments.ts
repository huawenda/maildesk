import { startTransition, useCallback, useEffect, useRef, useState } from "react"
import type {
  AttachmentListItem,
  AttachmentListQuery,
  AttachmentListStatus,
  AttachmentStateEvent,
  DownloadTask
} from "@shared/types"
import { mail } from "@/lib/ipc"
import { listDevAttachments, useDevAttachmentsOverride } from "@/lib/dev-attachments"
import { reportError } from "@/lib/report-error"

/** 每页固定行数：附件管理页按页取数（offset = page * PAGE_SIZE），不再滚动追加。 */
export const ATTACHMENTS_PAGE_SIZE = 50

export type AttachmentSort = NonNullable<AttachmentListQuery["sort"]>

export interface AttachmentProgressView {
  loaded: number
  total: number | null
}

/**
 * 附件管理页的数据层：分页查询 + 筛选/排序 + 实时状态。
 *
 * - 分页：固定每页 `ATTACHMENTS_PAGE_SIZE` 行；筛选/排序/搜索变化回到第 1 页。
 * - `attachments:state` / `attachments:progress` / `attachments:downloads` 三路事件只更新
 *   当前页里存在的行（Map 按 attachmentId），不整页重取。
 * - 同步事件（新邮件 / 对账新增）触发一次防抖静默刷新当前页。
 */
export function useAttachments({
  query: controlledQuery,
  onQueryChange
}: {
  /** 关键词由外部（标题栏搜索框）持有：附件页与邮件列表共用同一个搜索胶囊 */
  query?: string
  onQueryChange?: (value: string) => void
} = {}) {
  const [innerQuery, setInnerQuery] = useState("")
  const query = controlledQuery ?? innerQuery
  const setQuery = onQueryChange ?? setInnerQuery
  const [status, setStatus] = useState<AttachmentListStatus>("all")
  const [folderId, setFolderId] = useState("")
  const [sort, setSort] = useState<AttachmentSort>("time")
  const [direction, setDirection] = useState<"asc" | "desc">("desc")
  const [page, setPage] = useState(0)
  const pageRef = useRef(0)
  pageRef.current = page

  const [items, setItems] = useState<AttachmentListItem[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  const [live, setLive] = useState<Record<string, AttachmentStateEvent["status"] | "queued">>({})
  const [progress, setProgress] = useState<Record<string, AttachmentProgressView>>({})

  const requestRef = useRef(0)
  const devOverride = import.meta.env.DEV ? useDevAttachmentsOverride() : null
  const devOverrideRef = useRef(devOverride)
  devOverrideRef.current = devOverride
  const devSignature = devOverride ? String(devOverride.total) : ""
  const lastDevSignatureRef = useRef(devSignature)
  const [debouncedQuery, setDebouncedQuery] = useState("")

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query.trim()), 250)
    return () => window.clearTimeout(timer)
  }, [query])

  const buildQuery = useCallback(
    (pageIndex: number): AttachmentListQuery => ({
      q: debouncedQuery || undefined,
      status,
      folderId: folderId || undefined,
      offset: pageIndex * ATTACHMENTS_PAGE_SIZE,
      limit: ATTACHMENTS_PAGE_SIZE,
      sort,
      direction
    }),
    [debouncedQuery, status, folderId, sort, direction]
  )

  const loadRef = useRef<(pageIndex: number) => Promise<void>>(async () => undefined)

  const loadPage = useCallback(
    async (pageIndex: number) => {
      const seq = ++requestRef.current
      setLoading(true)
      try {
        const query = buildQuery(pageIndex)
        const dev = import.meta.env.DEV ? devOverrideRef.current : null
        const result = dev ? listDevAttachments(dev, query) : await mail.attachments.list(query)
        if (seq !== requestRef.current) return
        const maxPage = Math.max(0, Math.ceil(result.total / ATTACHMENTS_PAGE_SIZE) - 1)
        // 当前页因删除/筛选变化已越界：回落到最后一页重取
        if (pageIndex > maxPage) {
          setPage(maxPage)
          await loadRef.current(maxPage)
          return
        }
        // 50 行一页仍交给 transition：翻页与筛选控件保持即时响应
        startTransition(() => {
          setItems(result.items)
          setTotal(result.total)
          setFailed(false)
        })
      } catch {
        if (seq === requestRef.current) {
          setFailed(true)
          setItems([])
        }
      } finally {
        if (seq === requestRef.current) setLoading(false)
      }
    },
    [buildQuery]
  )
  loadRef.current = loadPage

  // 筛选 / 排序 / 搜索变化：回到第一页重新取
  const filterSignature = `${debouncedQuery}\u0000${status}\u0000${folderId}\u0000${sort}\u0000${direction}`
  useEffect(() => {
    setPage(0)
    pageRef.current = 0
    void loadPage(0)
    // loadPage 随筛选条件变化；签名相同（如仅 total 变化）不会重复触发
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterSignature])

  // 开启 / 关闭模拟或改总数：回到第一页重新取
  useEffect(() => {
    if (lastDevSignatureRef.current === devSignature) return
    lastDevSignatureRef.current = devSignature
    setPage(0)
    pageRef.current = 0
    void loadRef.current(0)
  }, [devSignature])

  const refresh = useCallback(() => {
    void loadPage(pageRef.current)
  }, [loadPage])

  const goToPage = useCallback(
    (next: number) => {
      const maxPage = Math.max(0, Math.ceil(total / ATTACHMENTS_PAGE_SIZE) - 1)
      const clamped = Math.max(0, Math.min(next, maxPage))
      if (clamped === pageRef.current) return
      pageRef.current = clamped
      setPage(clamped)
      void loadPage(clamped)
    },
    [loadPage, total]
  )

  const markItemCached = useCallback((attachmentId: string, cachedAt: number) => {
    setItems((current) =>
      current.some((item) => item.id === attachmentId)
        ? current.map((item) => (item.id === attachmentId ? { ...item, cachedAt } : item))
        : current
    )
  }, [])

  /** 删除本地副本后把该行改回「未下载」（缓存标记与另存路径都已清空）。 */
  const markItemRemoved = useCallback((attachmentId: string) => {
    setItems((current) =>
      current.some((item) => item.id === attachmentId)
        ? current.map((item) =>
            item.id === attachmentId ? { ...item, cachedAt: null, localPath: null } : item
          )
        : current
    )
  }, [])

  useEffect(() => {
    const offState = mail.attachments.onState((event) => {
      setLive((current) => {
        const next = { ...current }
        if (
          event.status === "cached" ||
          event.status === "canceled" ||
          event.status === "removed"
        ) {
          delete next[event.attachmentId]
        } else next[event.attachmentId] = event.status
        return next
      })
      if (event.status === "cached") {
        markItemCached(event.attachmentId, Date.now())
      }
      if (event.status === "removed") {
        markItemRemoved(event.attachmentId)
      }
      if (
        event.status === "cached" ||
        event.status === "error" ||
        event.status === "canceled" ||
        event.status === "removed"
      ) {
        setProgress((current) => {
          if (!(event.attachmentId in current)) return current
          const next = { ...current }
          delete next[event.attachmentId]
          return next
        })
      }
    })

    const offProgress = mail.attachments.onProgress((event) => {
      setProgress((current) => ({
        ...current,
        [event.attachmentId]: { loaded: event.loaded, total: event.total }
      }))
    })

    const applyTasks = (tasks: DownloadTask[]) => {
      setLive((current) => {
        const next = { ...current }
        for (const task of tasks) {
          if (
            task.status === "queued" ||
            task.status === "downloading" ||
            task.status === "prefetching"
          ) {
            next[task.attachmentId] = task.status
          } else if (task.status === "error") {
            next[task.attachmentId] = "error"
          } else {
            delete next[task.attachmentId]
          }
        }
        return next
      })
      for (const task of tasks) {
        if (task.status === "done") markItemCached(task.attachmentId, Date.now())
      }
    }
    const offDownloads = mail.attachments.onDownloads(applyTasks)
    // 页面挂载时可能已经有自动预取在跑：补一次快照，避免只显示「未下载」
    void mail.attachments
      .downloads()
      .then(applyTasks)
      .catch((error) => reportError("读取下载任务失败", error, { quiet: true }))

    return () => {
      offState()
      offProgress()
      offDownloads()
    }
  }, [markItemCached, markItemRemoved])

  // 同步有新邮件 / 对账新增时静默刷新当前页（防抖 1s，避免一次同步刷十次）
  useEffect(() => {
    let timer: number | null = null
    const off = mail.sync.onEvent((event) => {
      if (event.type !== "messages" && event.type !== "reconcile") return
      if (timer !== null) window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        timer = null
        void loadRef.current(pageRef.current)
      }, 1000)
    })
    return () => {
      off()
      if (timer !== null) window.clearTimeout(timer)
    }
  }, [])

  // 「下载中」筛选的集合在主进程内存里：传输开始/结束都要重查一次，否则行不会进出列表。
  // 只在「进行中 id 集合」变化时重查——进度事件每秒推 5 次，签名不变就不会触发。
  const statusRef = useRef(status)
  statusRef.current = status
  useEffect(() => {
    const active = new Map<string, string>()
    let signature = ""
    let timer: number | null = null

    const sync = () => {
      const next = [...active.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([id, state]) => `${id}:${state}`)
        .join(",")
      if (next === signature) return
      signature = next
      if (statusRef.current !== "downloading") return
      if (timer !== null) window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        timer = null
        void loadRef.current(pageRef.current)
      }, 300)
    }

    const offState = mail.attachments.onState((event) => {
      if (event.status === "prefetching" || event.status === "downloading") {
        active.set(event.attachmentId, event.status)
      } else {
        active.delete(event.attachmentId)
      }
      sync()
    })
    const offDownloads = mail.attachments.onDownloads((tasks) => {
      for (const task of tasks) {
        if (
          task.status === "queued" ||
          task.status === "downloading" ||
          task.status === "prefetching"
        ) {
          active.set(task.attachmentId, task.status)
        } else {
          active.delete(task.attachmentId)
        }
      }
      sync()
    })
    // 页面挂载时可能已经有自动预取在跑：先吃一次快照，把签名建起来
    void mail.attachments
      .downloads()
      .then((tasks) => {
        for (const task of tasks) {
          if (
            task.status === "queued" ||
            task.status === "downloading" ||
            task.status === "prefetching"
          ) {
            active.set(task.attachmentId, task.status)
          }
        }
        sync()
      })
      .catch((error) => reportError("读取下载任务失败", error, { quiet: true }))

    return () => {
      offState()
      offDownloads()
      if (timer !== null) window.clearTimeout(timer)
    }
  }, [])

  const setFilter = useCallback(
    (next: Partial<{ status: AttachmentListStatus; folderId: string }>) => {
      if (next.status !== undefined) setStatus(next.status)
      if (next.folderId !== undefined) setFolderId(next.folderId)
    },
    []
  )

  const clearFilters = useCallback(() => {
    setQuery("")
    setStatus("all")
    setFolderId("")
  }, [])

  return {
    query,
    setQuery,
    status,
    folderId,
    sort,
    direction,
    setSort,
    setDirection,
    setFilter,
    clearFilters,
    items,
    total,
    page,
    pageSize: ATTACHMENTS_PAGE_SIZE,
    pageCount: Math.max(1, Math.ceil(total / ATTACHMENTS_PAGE_SIZE)),
    setPage: goToPage,
    loading,
    failed,
    notice,
    setNotice,
    progress,
    live,
    refresh,
    markItemRemoved
  }
}
