import { logger } from "../log"
import type { SyncEvent } from "@shared/types"

type SyncListener = (event: SyncEvent) => void
const listeners = new Set<SyncListener>()

type SyncBroadcaster = (event: SyncEvent) => void
/** 窗口广播由启动时的组合层（manager.ts）注入，本模块不直接依赖 Electron。 */
let broadcastSync: SyncBroadcaster = () => undefined

export function setSyncBroadcaster(broadcaster: SyncBroadcaster): void {
  broadcastSync = broadcaster
}

/** 主进程内部订阅（托盘、通知）：与渲染层共用同一批事件，避免各写一套轮询。 */
export function onSyncEvent(listener: SyncListener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** 所有同步事件统一从这里广播，渲染层只订阅一个 channel。 */
export function emitSync(event: SyncEvent): void {
  for (const listener of listeners) {
    try {
      listener(event)
    } catch (error) {
      logger.error("[sync] listener failed", String(error))
    }
  }
  broadcastSync(event)
}
