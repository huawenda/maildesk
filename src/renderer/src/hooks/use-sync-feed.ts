import { useEffect, useRef, useState } from "react"
import type { SyncEvent, SyncState } from "@shared/types"
import { clearSyncLog, pushSyncLog } from "@/lib/sync-log"
import { mail } from "@/lib/ipc"

export interface SyncFeedHandlers {
  /** 文件夹清单变了：侧栏/列表的文件夹级数据要重拉。 */
  onFolderTick: () => void
  /** 列表数据变了（新邮件、正文补齐、对账、收件人修正）。 */
  onRefresh: () => void
  /** 未读数变了（对账后）。 */
  onUnread: () => void
  /** 删除守卫拦下了一次可疑的批量删除：界面提示，不重拉数据。 */
  onGuard?: (event: Extract<SyncEvent, { type: "guard" }>) => void
}

/**
 * 同步事件订阅与展示状态：连接状态、进度、耗时、事件时间线、历史回溯。
 *
 * 数据重拉不在这里做——通过 handlers 交回 App，避免 hook 直接摸列表/搜索状态。
 * 仅在 live（有账户）时订阅；dev 演示模式不会触发。
 */
export function useSyncFeed({ live, ...handlers }: SyncFeedHandlers & { live: boolean }) {
  const [state, setState] = useState<SyncState>("disconnected")
  const [error, setError] = useState<string | undefined>()
  const [lastSyncAt, setLastSyncAt] = useState<number | undefined>()
  const [startedAt, setStartedAt] = useState<number | null>(null)
  const [progress, setProgress] = useState<{ folder: string; fetched: number; total: number } | null>(null)
  const [bodies, setBodies] = useState<{ done: number; total: number } | null>(null)
  const [backfill, setBackfill] = useState<{ done: number; total: number } | null>(null)

  const handlersRef = useRef(handlers)
  handlersRef.current = handlers

  useEffect(() => {
    if (!live) {
      // 账户被删光 / 首次启动还没有账户：把上一轮留下的「已同步 · 刚刚」清干净，
      // 否则侧栏会显示一个不存在的同步状态（2026-11-29 用户反馈）
      setState("disconnected")
      setError(undefined)
      setLastSyncAt(undefined)
      setStartedAt(null)
      setProgress(null)
      setBodies(null)
      setBackfill(null)
      clearSyncLog()
      return
    }
    const off = mail.sync.onEvent((event) => {
      // 时间线走模块级 store：只有同步状态弹窗订阅，不再拖累 App 重渲染
      pushSyncLog(event)
      if (event.type === "state") {
        setState(event.status.state)
        setError(event.status.error)
        if (event.status.lastSyncAt) setLastSyncAt(event.status.lastSyncAt)
        // 状态里带完整快照：事件订阅晚于同步启动时也能立刻显示出进度
        setStartedAt(event.status.startedAt ?? null)
        setProgress(event.status.progress ?? null)
        setBodies(event.status.bodies ?? null)
      } else if (event.type === "progress") {
        setProgress({ folder: event.folder, fetched: event.fetched, total: event.total ?? 0 })
      } else if (event.type === "bodies") {
        setBodies(event.finished ? null : { done: event.done, total: event.total })
      } else if (event.type === "messages") {
        handlersRef.current.onFolderTick()
        // 主进程的本地变更回执（移动/删除/已读）added 恒为 0，界面已经改好了，
        // 再整箱重取就是白白闪一下；只有真来了新邮件（added > 0）或正文刚下完
        // （bodiesDone，摘要/附件标记已写库）才重拉列表
        if (event.added > 0 || event.bodiesDone) handlersRef.current.onRefresh()
      } else if (event.type === "reconcile") {
        // 服务器侧的删除/移动/已读/文件夹增删已被本地对齐，重拉列表与计数
        if (event.added + event.removed + event.moved + event.flags + (event.folders ?? 0) > 0) {
          handlersRef.current.onFolderTick()
          handlersRef.current.onRefresh()
          handlersRef.current.onUnread()
        }
      } else if (event.type === "archive") {
        // 自动归档改了本地行的 archived_at：重拉列表（徽标）与未读/文件夹计数
        if (event.archived > 0) {
          handlersRef.current.onRefresh()
          handlersRef.current.onFolderTick()
          handlersRef.current.onUnread()
        }
      } else if (event.type === "recipients") {
        // 收件人姓名被原始头修正：列表项里的 to/cc 是旧的，重拉一次即可
        if (event.updated > 0) handlersRef.current.onRefresh()
      } else if (event.type === "guard") {
        handlersRef.current.onGuard?.(event)
      } else if (event.type === "backfill") {
        setBackfill(event.finished ? null : { done: event.done, total: event.total })
      }
    })
    mail.sync
      .status()
      .then((snapshot) => {
        setState(snapshot.state)
        setError(snapshot.error)
        if (snapshot.lastSyncAt) setLastSyncAt(snapshot.lastSyncAt)
        setStartedAt(snapshot.startedAt ?? null)
        setProgress(snapshot.progress ?? null)
        setBodies(snapshot.bodies ?? null)
      })
      .catch(() => undefined)
    return off
  }, [live])

  return {
    state,
    error,
    lastSyncAt,
    startedAt,
    progress,
    bodies,
    backfill,
    setState,
    setLastSyncAt
  }
}
