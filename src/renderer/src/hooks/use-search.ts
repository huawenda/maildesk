import { startTransition, useCallback, useEffect, useState } from "react"
import type { SearchScope } from "@/components/TitleBarSearch"
import { mail } from "@/lib/ipc"
import { summaryToMessage } from "@/lib/live"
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
 * 输入停顿 200ms 才查；真实模式走主进程 `search:query`（跨文件夹、按时间倒序），
 * dev 没有账户时在内存里按当前列表过滤。结果直接作为列表数据用，没有候选浮层。
 */
export function useSearch({ live, items }: { live: boolean; items: Message[] }) {
  const [query, setQuery] = useState("")
  const [scope, setScope] = useState<SearchScope>("all")
  const [results, setResults] = useState<Message[]>([])
  const [focusToken, setFocusToken] = useState(0)
  const [searching, setSearching] = useState(false)
  const [total, setTotal] = useState(0)
  const [expanded, setExpanded] = useState(false)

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
    if (!live) {
      setSearching(false)
      const fields: Record<SearchScope, (message: Message) => string[]> = {
        all: (message) => [
          message.fromName,
          message.fromEmail,
          ...message.to,
          message.subject,
          ...message.body,
          message.snippet
        ],
        from: (message) => [message.fromName, message.fromEmail],
        to: (message) => message.to,
        subject: (message) => [message.subject],
        body: (message) => [...message.body, message.snippet]
      }
      const needle = keyword.toLowerCase()
      const matched = items.filter((message) => fields[scope](message).join(" ").toLowerCase().includes(needle))
      // 结果可能上千行：交给 transition，输入框保持即时响应
      startTransition(() => {
        setResults(matched)
        setTotal(matched.length)
        setSearching(false)
      })
      return
    }
    let cancelled = false
    setSearching(true)
    const timer = window.setTimeout(() => {
      // 计数失败 / 旧 preload 没有 count 时不能让整次搜索失败：退回「只显示结果」
      const countPromise =
        typeof mail.search.count === "function"
          ? mail.search.count(keyword, { scope }).catch(() => 0)
          : Promise.resolve(0)
      Promise.all([mail.search.query(keyword, { limit: expanded ? 5000 : 200, scope }), countPromise])
        .then(([result, count]) => {
          if (!cancelled) {
            // 同上：结果落地是过渡更新，「搜索中…」的状态条可以等这一帧结束
            startTransition(() => {
              setResults(result.map(summaryToMessage))
              setTotal(count)
              setSearching(false)
            })
          }
        })
        .catch(() => {
          if (!cancelled) setSearching(false)
        })
    }, 200)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [query, scope, live, items, expanded])

  /** Ctrl+K / `/`：只把焦点送回输入框（不清空关键词）。 */
  const focus = useCallback(() => setFocusToken((token) => token + 1), [])
  /** Esc / 切文件夹：清空关键词，回到原来的列表。 */
  const clear = useCallback(() => setQuery(""), [])
  /** 「显示全部」：被 MessageList（memo）当 prop 用，必须是稳定引用 */
  const expand = useCallback(() => setExpanded(true), [])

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
    focusToken,
    setQuery,
    setScope,
    setResults,
    focus,
    clear
  }
}
