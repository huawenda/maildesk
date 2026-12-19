import { startTransition, useCallback, useEffect, useRef, useState } from "react"
import type { SearchScope } from "@/components/TitleBarSearch"
import type { MailDataSource } from "@/lib/data-source"
import type { Message } from "@/lib/message"

const SCOPE_LABELS: Record<SearchScope, string> = {
  all: "全部",
  from: "发件人",
  to: "收件人",
  subject: "标题",
  body: "正文"
}

/**
 * 标题栏搜索：关键词 / 范围 / 结果 / 聚焦令牌。
 *
 * 输入停顿后查询；实时模式走数据源 `search`（主进程跨文件夹、按时间倒序），
 * 演示模式由数据源在内存里过滤。结果直接作为列表数据用，没有候选浮层。
 */
export function useSearch({ dataSource }: { dataSource: MailDataSource }) {
  const [query, setQuery] = useState("")
  const [scope, setScope] = useState<SearchScope>("all")
  const [results, setResults] = useState<Message[]>([])
  const [focusToken, setFocusToken] = useState(0)
  const [searching, setSearching] = useState(false)
  const [total, setTotal] = useState(0)
  const [expanded, setExpanded] = useState(false)
  const [reloadToken, setReloadToken] = useState(0)
  const resultsRef = useRef(results)
  resultsRef.current = results
  const totalRef = useRef(total)
  totalRef.current = total

  const active = query.trim().length > 0

  // 换关键词 / 换范围时回到「前 200 封」，用户点「显示全部」才展开
  useEffect(() => {
    setExpanded(false)
  }, [query, scope])

  useEffect(() => {
    const keyword = query.trim()
    if (!keyword) {
      setResults([])
      setTotal(0)
      setSearching(false)
      return
    }
    let cancelled = false
    setSearching(true)
    const timer = window.setTimeout(() => {
      dataSource
        .search({ query: keyword, scope, limit: expanded ? 5000 : 200 })
        .then(({ results: next, total: count }) => {
          if (!cancelled) {
            // 结果落地是过渡更新，「搜索中…」的状态条可以等这一帧结束
            startTransition(() => {
              setResults(next)
              setTotal(count)
              setSearching(false)
            })
          }
        })
        .catch(() => {
          if (!cancelled) setSearching(false)
        })
    }, dataSource.searchDelayMs)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [query, scope, dataSource, expanded, reloadToken])

  /** Ctrl+K / `/`：只把焦点送回输入框（不清空关键词）。 */
  const focus = useCallback(() => setFocusToken((token) => token + 1), [])
  /** Esc / 切文件夹：清空关键词，回到原来的列表。 */
  const clear = useCallback(() => setQuery(""), [])
  /** 「显示全部」：被 MessageList（memo）当 prop 用，必须是稳定引用 */
  const expand = useCallback(() => setExpanded(true), [])

  /**
   * 删除 / 移动搜索结果后先本地剔除并同步扣减 total，避免出现「找到 29 封 · 已显示 0 封」的矛盾；
   * 返回剔除后的剩余总数，调用方据此决定是重新查库还是退出搜索。
   */
  const removeResults = useCallback((ids: string[]): { removed: number; remaining: number } => {
    const idSet = new Set(ids)
    const current = resultsRef.current
    const next = current.filter((message) => !idSet.has(message.id))
    const removed = current.length - next.length
    if (removed === 0) return { removed: 0, remaining: totalRef.current }
    const remaining = Math.max(0, totalRef.current - removed)
    resultsRef.current = next
    totalRef.current = remaining
    setResults(next)
    setTotal(remaining)
    return { removed, remaining }
  }, [])

  /** 重新查一次当前关键词（删除/移动后与库对齐，拿到下一页/剩余总数）。 */
  const reload = useCallback(() => setReloadToken((token) => token + 1), [])

  return {
    query,
    scope,
    scopeLabel: SCOPE_LABELS[scope],
    results,
    total,
    active,
    searching,
    expanded,
    expand,
    removeResults,
    reload,
    focusToken,
    setQuery,
    setScope,
    setResults,
    focus,
    clear
  }
}
