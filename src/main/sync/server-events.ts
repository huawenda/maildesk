/**
 * 服务器侧事件（QRESYNC VANISHED / IDLE EXPUNGE / FLAGS）落库与计数合并：
 * 把成批事件合并成一次 COUNT 与一次 reconcile 事件，避免每个 UID 都全表统计。
 */
import type { ExpungeEvent, FlagsEvent } from "imapflow"
import type { Account, SyncEvent } from "@shared/types"
import { logger } from "../log"
import { countFolder, deleteMessageByUid, updateFlagsByUid } from "../db/messages"
import { findFolderByPath, updateFolderCounts } from "../db/folders"
import { deletePendingFlag } from "../db/sync-state"
import { dropMessageCaches } from "../attachments"

const DEBUG = Boolean(process.env.MAILDESK_SYNC_DEBUG)

export interface ServerEventsOptions {
  account: Account
  stopped(): boolean
  suppressed(): boolean
  emit(event: SyncEvent): void
  pendingFlags: Map<string, boolean>
}

export class ServerEventsController {
  private readonly dirtyCounts = new Set<string>()
  private countsTimer: NodeJS.Timeout | null = null
  /** 合并到下一次计数刷新一并上报的服务器侧删除 / 标志变化数。 */
  private dirtyExpunged = 0
  private dirtyFlagChanges = 0

  constructor(private readonly opts: ServerEventsOptions) {}

  /**
   * 服务端删除（QRESYNC VANISHED / IDLE EXPUNGE）。事件带 UID 才处理；
   * 没有 UID 的旧式 EXPUNGE 只有序列号，交给对账按 UID 差集处理。
   */
  onExpunge(event: ExpungeEvent): void {
    if (this.opts.stopped() || this.opts.suppressed() || typeof event.uid !== "number") return
    const folder = findFolderByPath(this.opts.account.id, event.path)
    if (!folder) return
    const messageId = deleteMessageByUid(folder.id, event.uid)
    if (!messageId) return
    // 附件缓存按 message id 建目录；服务器删了就没有再取回的可能
    dropMessageCaches([messageId])
    this.dirtyExpunged += 1
    this.markCountsDirty(folder.id)
    if (DEBUG) logger.info("[sync] vanished", this.opts.account.email, folder.path, event.uid)
  }

  /**
   * 服务端标志变化。本地有同一封的待推送项且值不同时，以本地为准，等 flushFlags
   * 推上去；一旦服务器值与本地一致，就清掉待推送项，避免下次再推一遍。
   */
  onFlags(event: FlagsEvent): void {
    if (this.opts.stopped() || this.opts.suppressed() || typeof event.uid !== "number") return
    const folder = findFolderByPath(this.opts.account.id, event.path)
    if (!folder) return
    const key = folder.id + ":" + String(event.uid)
    const seen = event.flags.has("\\Seen")
    const flagged = event.flags.has("\\Flagged")
    const pending = this.opts.pendingFlags.get(key)
    if (pending !== undefined) {
      if (pending !== seen) return
      this.opts.pendingFlags.delete(key)
      deletePendingFlag(folder.id, event.uid)
    }
    if (!updateFlagsByUid(folder.id, event.uid, seen, flagged)) return
    this.dirtyFlagChanges += 1
    this.markCountsDirty(folder.id)
  }

  /** CONDSTORE CHANGEDSINCE 批量修正了多少封标志：计入下一次合并事件。 */
  noteFlagChanges(folderId: string, count: number): void {
    if (count <= 0) return
    this.dirtyFlagChanges += count
    this.markCountsDirty(folderId)
  }

  /** 批量事件合并成一次计数刷新与一次列表刷新，避免每个 UID 都 COUNT 整箱。 */
  private markCountsDirty(folderId: string): void {
    this.dirtyCounts.add(folderId)
    if (this.countsTimer) return
    this.countsTimer = setTimeout(() => {
      this.countsTimer = null
      const ids = [...this.dirtyCounts]
      this.dirtyCounts.clear()
      const removed = this.dirtyExpunged
      const flags = this.dirtyFlagChanges
      this.dirtyExpunged = 0
      this.dirtyFlagChanges = 0
      if (this.opts.stopped() || ids.length === 0) return
      for (const id of ids) updateFolderCounts(id, countFolder(id))
      // 服务器侧的删除/已读没有走本地乐观更新，必须让界面重拉当前列表；
      // 用 reconcile 事件（而非 messages + added:0）表达「本地库被服务器修正了」。
      if (removed > 0 || flags > 0) {
        this.opts.emit({
          type: "reconcile",
          accountId: this.opts.account.id,
          added: 0,
          removed,
          moved: 0,
          flags
        })
      }
    }, 200)
    this.countsTimer.unref?.()
  }

  /** 引擎停止：清掉合并定时器与待上报计数。 */
  reset(): void {
    if (this.countsTimer) clearTimeout(this.countsTimer)
    this.countsTimer = null
    this.dirtyCounts.clear()
    this.dirtyExpunged = 0
    this.dirtyFlagChanges = 0
  }
}
