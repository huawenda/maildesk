import { useEffect, useState } from "react"
import type { SyncState } from "@shared/types"

/**
 * 侧栏 / 标题栏 / 列表空状态共用的同步状态文案。
 *
 * 文案里有两处随时间变化：「已同步 · N 分钟前」和「正在连接…（12s）」。
 * 早先由 App 持有 `clock` 定时器、每 30s（同步中每 1s）强制整棵树重渲染；
 * 2026-12-07 改成让这几个字自己走时——App 不再为了更新时间而重渲染，
 * Reader / 列表 / 侧栏也就不会被一个钟表拖着跑。
 */
function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs)
    return () => window.clearInterval(timer)
  }, [intervalMs])
  return now
}

const timeAgo = (now: number, timestamp: number): string => {
  const minutes = Math.max(0, Math.round((now - timestamp) / 60_000))
  if (minutes < 1) return "刚刚"
  if (minutes < 60) return `${minutes} 分钟前`
  const hours = Math.round(minutes / 60)
  return hours < 24 ? `${hours} 小时前` : `${Math.round(hours / 24)} 天前`
}

export interface SyncStatusLabelProps {
  /** 一个账户都没有：不能显示「已同步」 */
  live: boolean
  state: SyncState
  error?: string
  /** 本轮同步开始的时刻 */
  startedAt: number | null
  progress: { folder: string; fetched: number; total: number } | null
  bodies: { done: number; total: number } | null
  backfill: { done: number; total: number } | null
  lastSyncAt?: number
  /** 文件夹 path → 界面上的名字 */
  folderLabelOf: (path: string) => string
}

export function SyncStatusLabel({
  live,
  state,
  error,
  startedAt,
  progress,
  bodies,
  backfill,
  lastSyncAt,
  folderLabelOf
}: SyncStatusLabelProps) {
  const syncing = state === "connecting" || state === "selecting" || state === "fetching"
  // 只有同步中才需要秒级刷新，其余时候分钟级就够
  const now = useNow(syncing ? 1_000 : 30_000)
  const elapsed = startedAt ? Math.max(0, Math.round((now - startedAt) / 1000)) : 0

  if (!live) return <>尚未连接账户</>
  if (syncing) {
    if (state === "connecting") return <>正在连接服务器…（{elapsed}s）</>
    if (state === "selecting") {
      return <>正在打开{progress ? " " + folderLabelOf(progress.folder) : "文件夹"}…</>
    }
    return (
      <>
        {progress
          ? `正在下载 ${folderLabelOf(progress.folder)} ${progress.fetched} / ${progress.total || "?"}`
          : `正在下载邮件…（${elapsed}s）`}
      </>
    )
  }
  if (bodies) return <>正在下载正文 {bodies.done} / {bodies.total}</>
  if (backfill) return <>补全历史 {backfill.done} / {backfill.total}</>
  if (state === "error") return <>{error ?? "同步出错"}</>
  if (lastSyncAt) return <>已同步 · {timeAgo(now, lastSyncAt)}</>
  return <>尚未同步</>
}
