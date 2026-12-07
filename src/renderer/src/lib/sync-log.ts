import type { SyncEvent } from "@shared/types"

export interface SyncEventLogEntry {
  at: number
  event: SyncEvent
}

/** 最近事件时间线的容量上限：只留最近 200 条（与弹窗里的说明一致）。 */
const MAX_ENTRIES = 200

/**
 * 同步事件时间线放在模块级：事件每秒都有，若挂在 App state 上会让整棵树
 * （侧栏、标题栏、页签、列表）跟着重渲染；只有懒加载的同步状态弹窗通过
 * useSyncExternalStore 订阅这份数据（2026-12-07）。
 */
let entries: SyncEventLogEntry[] = []
const listeners = new Set<() => void>()

/** 时间线里的同类进度可以合并成一行（只保留最新的值）。 */
function sameProgress(a: SyncEvent, b: SyncEvent): boolean {
  if (a.type === "progress" && b.type === "progress") {
    return a.folder === b.folder && a.accountId === b.accountId
  }
  if (a.type === "bodies" && b.type === "bodies") return a.accountId === b.accountId
  if (a.type === "backfill" && b.type === "backfill") {
    return a.folderId === b.folderId && a.accountId === b.accountId
  }
  return false
}

function emit(): void {
  for (const listener of listeners) listener()
}

export function pushSyncLog(event: SyncEvent): void {
  // 0 / N 的开始进度没有信息量，不进时间线
  if (event.type === "progress" && event.fetched === 0) return
  const last = entries[entries.length - 1]
  // 同一状态连续重复（例如逐个文件夹「正在打开」）不刷屏
  if (
    event.type === "state" &&
    last?.event.type === "state" &&
    last.event.status.state === event.status.state &&
    last.event.status.folder === event.status.folder &&
    last.event.status.error === event.status.error
  ) {
    return
  }
  const entry: SyncEventLogEntry = { at: Date.now(), event }
  // 同类进度只保留最新一条：进度每 50 封发一次，全部记下来会刷屏
  if (last && sameProgress(last.event, event)) {
    entries = [...entries.slice(0, -1), entry]
  } else {
    entries = entries.length >= MAX_ENTRIES ? [...entries.slice(1), entry] : [...entries, entry]
  }
  emit()
}

/** 账户被删光 / 还没配置账户时清空，避免弹窗里留着上一轮的假事件。 */
export function clearSyncLog(): void {
  if (entries.length === 0) return
  entries = []
  emit()
}

export function subscribeSyncLog(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getSyncLog(): SyncEventLogEntry[] {
  return entries
}
