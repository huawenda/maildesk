import { useCallback, useEffect, useRef, useState } from "react"
import type { FirstSyncPhase, FirstSyncSnapshot, SyncEvent, SyncState } from "@shared/types"
import { clearSyncLog, pushSyncLog } from "@/lib/sync-log"
import { syncEventAccountId } from "@/lib/sync-events"
import { invalidateFromEvent, type SyncInvalidation } from "@/lib/invalidation"
import { mail } from "@/lib/ipc"
import { reportError } from "@/lib/report-error"

export interface SyncFeedHandlers {
  /** 需要失效的界面缓存（文件夹清单 / 未读 / 具体文件夹列表），由调用方决定重取范围。 */
  onInvalidate: (invalidation: SyncInvalidation) => void
  /** 删除守卫拦下了一次可疑的批量删除：界面提示，不重拉数据。 */
  onGuard?: (event: Extract<SyncEvent, { type: "guard" }>) => void
  /** 首次同步完成：Toast 总结（文件夹数 / 封数 / 用时）。 */
  onFirstSyncDone?: (summary: { folders: number; messages: number; durationMs?: number }) => void
  /** 一轮归档结束：即使对话框已关闭也要有完成反馈。 */
  onArchiveDone?: (summary: { archived: number; skipped: number; failed: number; stopped?: boolean }) => void
}

/** 首次同步卡片用的轻量进度（事件与快照统一成这一份形状）。 */
export interface FirstSyncProgress {
  phase: FirstSyncPhase
  foldersTotal: number
  foldersDone: number
  messagesFetched: number
  /** 补全历史阶段的真实回溯进度（跨全部启用文件夹汇总） */
  backfillDone?: number
  backfillTotal?: number
  /** 当前正在同步的文件夹 path */
  folder?: string
  done?: boolean
  error?: string
  paused?: boolean
}

function firstProgressOf(snapshot: FirstSyncSnapshot | null | undefined): FirstSyncProgress | null {
  if (!snapshot || snapshot.phase === "ready") return null
  return {
    phase: snapshot.phase,
    foldersTotal: snapshot.foldersTotal,
    foldersDone: snapshot.foldersDone,
    messagesFetched: snapshot.messagesFetched,
    ...(snapshot.backfillDone !== undefined ? { backfillDone: snapshot.backfillDone } : {}),
    ...(snapshot.backfillTotal !== undefined ? { backfillTotal: snapshot.backfillTotal } : {}),
    ...(snapshot.error ? { error: snapshot.error } : {}),
    ...(snapshot.paused ? { paused: true } : {})
  }
}

/**
 * 单个账户的同步展示状态。多账户各自一份，界面只投影当前账户，
 * 避免第二个账户的进度/错误覆盖第一个（2026-12-14）。
 */
export interface AccountSyncFeed {
  state: SyncState
  error?: string
  lastSyncAt?: number
  startedAt: number | null
  progress: { folder: string; fetched: number; total: number } | null
  bodies: { done: number; total: number } | null
  backfill: { done: number; total: number } | null
  /** 首次同步进度；ready / 没有记录时为空 */
  firstSync: FirstSyncProgress | null
}

export const EMPTY_SYNC_FEED: AccountSyncFeed = {
  state: "disconnected",
  startedAt: null,
  progress: null,
  bodies: null,
  backfill: null,
  firstSync: null
}

function sameProgress<T extends object>(a: T | null, b: T | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  const keys = Object.keys(a) as (keyof T)[]
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key])
}

function sameFirstSync(a: FirstSyncProgress | null, b: FirstSyncProgress | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return (
    a.phase === b.phase &&
    a.foldersTotal === b.foldersTotal &&
    a.foldersDone === b.foldersDone &&
    a.messagesFetched === b.messagesFetched &&
    a.backfillDone === b.backfillDone &&
    a.backfillTotal === b.backfillTotal &&
    a.folder === b.folder &&
    a.done === b.done &&
    a.error === b.error &&
    a.paused === b.paused
  )
}

function sameFeed(a: AccountSyncFeed, b: AccountSyncFeed): boolean {
  return (
    a.state === b.state &&
    a.error === b.error &&
    a.lastSyncAt === b.lastSyncAt &&
    a.startedAt === b.startedAt &&
    sameProgress(a.progress, b.progress) &&
    sameProgress(a.bodies, b.bodies) &&
    sameProgress(a.backfill, b.backfill) &&
    sameFirstSync(a.firstSync, b.firstSync)
  )
}

/**
 * 同步事件订阅与展示状态：连接状态、进度、耗时、事件时间线、历史回溯。
 *
 * 状态按 `accountId` 分桶；返回值 `feed` 是当前账户（`activeAccountId`）的投影，
 * `feeds` 供需要汇总其他账户的界面使用。数据重拉不在这里做——通过 handlers 交回 App。
 * 仅在 live（有账户）时订阅；dev 演示模式不会触发。
 */
export function useSyncFeed({
  live,
  activeAccountId,
  ...handlers
}: SyncFeedHandlers & { live: boolean; activeAccountId?: string | null }) {
  const [feeds, setFeeds] = useState<Record<string, AccountSyncFeed>>({})
  // 事件回调里要读最新值做「快照会不会覆盖新状态」的判断，不能依赖闭包里的 state
  const feedsRef = useRef<Record<string, AccountSyncFeed>>({})
  const handlersRef = useRef(handlers)
  handlersRef.current = handlers

  const apply = useCallback((accountId: string, patch: Partial<AccountSyncFeed>) => {
    const current = feedsRef.current[accountId] ?? EMPTY_SYNC_FEED
    const next = { ...current, ...patch }
    if (sameFeed(current, next)) return
    feedsRef.current = { ...feedsRef.current, [accountId]: next }
    setFeeds(feedsRef.current)
  }, [])

  useEffect(() => {
    if (!live) {
      // 账户被删光 / 首次启动还没有账户：把上一轮留下的「已同步 · 刚刚」清干净，
      // 否则侧栏会显示一个不存在的同步状态（2026-11-29 用户反馈）
      feedsRef.current = {}
      setFeeds({})
      clearSyncLog()
      return
    }
    const off = mail.sync.onEvent((event) => {
      // 时间线走模块级 store：只有同步状态页订阅，不再拖累 App 重渲染
      pushSyncLog(event)
      const accountId = syncEventAccountId(event)
      if (event.type === "state") {
        const status = event.status
        if (accountId) {
          apply(accountId, {
            state: status.state,
            error: status.error,
            // 状态里带完整快照：事件订阅晚于同步启动时也能立刻显示出进度
            startedAt: status.startedAt ?? null,
            progress: status.progress ?? null,
            bodies: status.bodies ?? null,
            firstSync: firstProgressOf(status.firstSync),
            ...(status.lastSyncAt ? { lastSyncAt: status.lastSyncAt } : {})
          })
        }
      } else if (event.type === "first-sync") {
        if (event.done) {
          handlersRef.current.onFirstSyncDone?.({
            folders: event.foldersTotal,
            messages: event.messagesFetched,
            ...(event.durationMs !== undefined ? { durationMs: event.durationMs } : {})
          })
        }
        if (accountId) {
          apply(accountId, {
            firstSync:
              event.phase === "ready" || event.done
                ? null
                : {
                    phase: event.phase,
                    foldersTotal: event.foldersTotal,
                    foldersDone: event.foldersDone,
                    messagesFetched: event.messagesFetched,
                    ...(event.backfillDone !== undefined ? { backfillDone: event.backfillDone } : {}),
                    ...(event.backfillTotal !== undefined ? { backfillTotal: event.backfillTotal } : {}),
                    ...(event.folder ? { folder: event.folder } : {}),
                    ...(event.error ? { error: event.error } : {}),
                    ...(event.paused ? { paused: true } : {})
                  }
          })
        }
      } else if (event.type === "progress") {
        if (accountId) {
          apply(accountId, {
            progress: { folder: event.folder, fetched: event.fetched, total: event.total ?? 0 }
          })
        }
      } else if (event.type === "bodies") {
        if (accountId) {
          apply(accountId, { bodies: event.finished ? null : { done: event.done, total: event.total } })
        }
      } else if (event.type === "messages") {
        // 失效范围由 invalidateFromEvent 统一给出：本地变更回执（added = 0）不重取列表
      } else if (event.type === "folders") {
        // 首轮 LIST 只有增删、没有邮件事件（空邮箱）：侧栏必须立刻建树
      } else if (event.type === "archive") {
        handlersRef.current.onArchiveDone?.({
          archived: event.archived,
          skipped: event.skipped,
          failed: event.failed,
          ...(event.stopped ? { stopped: true } : {})
        })
      } else if (event.type === "guard") {
        handlersRef.current.onGuard?.(event)
      } else if (event.type === "backfill") {
        if (accountId) {
          apply(accountId, {
            backfill: event.finished ? null : { done: event.done, total: event.total }
          })
        }
      }
      const invalidation = invalidateFromEvent(event)
      if (invalidation) handlersRef.current.onInvalidate(invalidation)
    })
    return off
  }, [live, apply])

  // 启动/切换账户时补一次快照：只补还没有事件流、或者仍是「未连接」的账户，
  // 避免一个迟到的主进程快照把已经推进的进度倒回去
  useEffect(() => {
    if (!live || !activeAccountId) return
    let cancelled = false
    mail.sync
      .status(activeAccountId)
      .then((snapshot) => {
        if (cancelled) return
        const existing = feedsRef.current[activeAccountId]
        if (existing && existing.state !== "disconnected") return
        apply(activeAccountId, {
          state: snapshot.state,
          error: snapshot.error,
          startedAt: snapshot.startedAt ?? null,
          progress: snapshot.progress ?? null,
          bodies: snapshot.bodies ?? null,
          firstSync: firstProgressOf(snapshot.firstSync),
          ...(snapshot.lastSyncAt ? { lastSyncAt: snapshot.lastSyncAt } : {})
        })
      })
      .catch((error) => reportError("读取同步状态失败", error, { quiet: true }))
    return () => {
      cancelled = true
    }
  }, [live, activeAccountId, apply])

  const feed = (activeAccountId && feeds[activeAccountId]) || EMPTY_SYNC_FEED
  return { feed, feeds }
}
