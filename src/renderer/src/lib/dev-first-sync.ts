import { useSyncExternalStore } from "react"
import type { FirstSyncPhase } from "@shared/types"

const STORAGE_KEY = "maildesk.devFirstSyncPreview"

/**
 * 开发模式下的首次同步模拟数据（只影响渲染层展示，不请求主进程、不改数据库）。
 * 生产构建里恒返回 null，不读 localStorage。
 */
export interface DevFirstSyncOverride {
  phase: FirstSyncPhase
  foldersDone: number
  foldersTotal: number
  messagesFetched: number
  backfillDone: number
  backfillTotal: number
  folderProgress: { folder: string; fetched: number; total: number } | null
  bodies: { done: number; total: number } | null
  missingBody: number
  paused: boolean
  error: string | null
}

export function defaultDevFirstSyncOverride(): DevFirstSyncOverride {
  return {
    phase: "folders",
    foldersDone: 5,
    foldersTotal: 14,
    messagesFetched: 127,
    backfillDone: 24,
    backfillTotal: 93,
    folderProgress: { folder: "INBOX", fetched: 120, total: 150 },
    bodies: { done: 65, total: 69 },
    missingBody: 4,
    paused: false,
    error: null
  }
}

const listeners = new Set<() => void>()
let snapshot: DevFirstSyncOverride | null = null
let loaded = false

function readStored(): DevFirstSyncOverride | null {
  if (!import.meta.env.DEV) return null
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<DevFirstSyncOverride>
    if (!parsed || typeof parsed !== "object" || typeof parsed.phase !== "string") return null
    return { ...defaultDevFirstSyncOverride(), ...parsed }
  } catch {
    return null
  }
}

function ensureLoaded(): void {
  if (loaded || !import.meta.env.DEV) return
  loaded = true
  snapshot = readStored()
}

function emit(): void {
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  ensureLoaded()
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function getSnapshot(): DevFirstSyncOverride | null {
  ensureLoaded()
  return snapshot
}

function getServerSnapshot(): null {
  return null
}

export function getDevFirstSyncOverride(): DevFirstSyncOverride | null {
  ensureLoaded()
  return snapshot
}

export function setDevFirstSyncOverride(next: DevFirstSyncOverride | null): void {
  if (!import.meta.env.DEV) return
  loaded = true
  snapshot = next
  try {
    if (next) window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
    else window.localStorage.removeItem(STORAGE_KEY)
  } catch {
    /* 隐私模式写不了，不影响当前会话预览 */
  }
  emit()
}

export function useDevFirstSyncOverride(): DevFirstSyncOverride | null {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
}
