import { logger } from "../log"
/**
 * 双向对账（从 engine.ts 拆出）：枚举服务器 UID/FLAGS 与本地库比对，
 * 认领被移动的邮件（Message-ID）、补拉新邮件、删除服务器已消失的、回写已读态与游标。
 *
 * 何时对账（15 分钟 / 手动 / 深度轮次）仍由 engine 决定，这里只做一轮扫描。
 */
import type { ImapFlow, MessageStructureObject } from "imapflow"
import type { Folder, SyncEvent } from "@shared/types"
import type { IncomingMessage, LocalUidRow } from "../db/messages"
import { dropMessageCaches } from "../attachments"
import { countFolder, deleteMessages as deleteMessageRows, folderUidIndex, moveMessageRow, saveIncomingWithCarry, setReadById } from "../db/messages"
import { updateFolderCounts, updateFolderCursor } from "../db/folders"
import { setFolderLastError, clearFolderGuardError } from "../db/sync-state"
import { bumpPendingMoves, deletePendingMove, pendingMovesForSource, pendingMovesForTarget, type PendingMove } from "../db/pending"
import { guardDeletion } from "./guards"
import { toIncoming } from "./parse"

const DEBUG = Boolean(process.env.MAILDESK_SYNC_DEBUG)
/** 单个文件夹参与对账的封数上限：再大就只做增量，避免每次拖回几十万个 UID。 */
const RECONCILE_MAX_MESSAGES = 20_000
/** 对账补头部时一次取的 UID 数。 */
const RECONCILE_FETCH = 200
const BATCH_SIZE = 50
/** 与 engine 的 STRUCTURE_QUERY 保持一致：收件人姓名必须取自原始头。 */
const HEADER_QUERY = {
  envelope: true,
  flags: true,
  internalDate: true,
  size: true,
  bodyStructure: true,
  headers: ["to", "cc"]
}

export interface ReconcileContext {
  accountId: string
  accountEmail: string
  client(): ImapFlow | null
  stopped(): boolean
  /** 用户刚点的已读还没推上去时，别被服务器旧状态覆盖。 */
  pendingFlag(folderId: string, uid: number): boolean
  fetchBodies(folderId: string, items: { uid: number; structure?: MessageStructureObject }[]): Promise<void>
  /** 对账时新插入的邮件（含离线期间到达的）：同步层据此自动预取附件。 */
  trackArrivals?(folderId: string, uids: number[]): void
  emit(event: SyncEvent): void
}

export interface ReconcileOptions {
  folders: Folder[]
  targets: Folder[]
  foldersRemoved: number
  /** 触发原因：manual / timer / bootstrap，只用于日志。 */
  reason: string
  statusOf(folderId: string): string | undefined
  markScanned(folderIds: string[]): void
}

export async function reconcileFolders(ctx: ReconcileContext, opts: ReconcileOptions): Promise<void> {
  const client = ctx.client()
  if (!client) return
  const { folders, targets, foldersRemoved } = opts

  const serverIndex = new Map<string, Map<number, boolean>>()
  const serverMeta = new Map<string, { uidValidity: number; uidNext: number; maxUid: number }>()
  for (const folder of targets) {
    if (ctx.stopped()) return
    const lock = await client.getMailboxLock(folder.path)
    try {
      const mailbox = client.mailbox
      if (!mailbox) continue
      const uidValidity = Number(mailbox.uidValidity)
      const uidNext = Number(mailbox.uidNext)
      // UIDVALIDITY 变了交给 syncFolder 整箱重拉，这里不碰
      if (folder.uidValidity !== uidValidity) continue
      const exists = Number(mailbox.exists ?? 0)
      if (exists > RECONCILE_MAX_MESSAGES) {
        logger.warn("[sync] reconcile skipped, folder too large", folder.path, exists)
        continue
      }
      const seen = new Map<number, boolean>()
      let maxUid = 0
      if (exists > 0) {
        for await (const message of client.fetch("1:*", { uid: true, flags: true }, { uid: true })) {
          if (typeof message.uid !== "number") continue
          seen.set(message.uid, message.flags ? message.flags.has("\\Seen") : false)
          if (message.uid > maxUid) maxUid = message.uid
        }
      }
      serverIndex.set(folder.id, seen)
      serverMeta.set(folder.id, { uidValidity, uidNext, maxUid })
    } finally {
      lock.release()
    }
  }
  if (DEBUG) {
    for (const folder of folders) {
      const server = serverIndex.get(folder.id)
      logger.info(
        "[sync] scan",
        folder.path,
        "server",
        server ? server.size : -1,
        "local",
        folderUidIndex(folder.id).size
      )
    }
  }

  const vanished: LocalUidRow[] = []
  const arrivals: { folder: Folder; uids: number[] }[] = []
  for (const folder of folders) {
    const server = serverIndex.get(folder.id)
    if (!server) continue
    const local = folderUidIndex(folder.id)
    const live = [...local.values()].filter((row) => !row.archivedAt && row.uid >= 1)
    const missing = live.filter((row) => !server.has(row.uid))
    const guard = guardDeletion({
      known: live.length,
      missing: missing.length,
      serverCount: server.size,
      // 能走到这里说明 UID 扫描已经完整结束；FETCH 抛错会在外层中止整轮
      observedComplete: true
    })
    if (guard.allowed) {
      vanished.push(...missing)
      // 服务器列表恢复健康：清掉上一次的 guard:*（不碰普通同步错误）
      clearFolderGuardError(folder.id)
    } else {
      // 宁可这一轮不删，也不要在服务器列表不可信时清空本地
      logger.warn(
        "[sync] delete guard",
        folder.path,
        guard.reason,
        "server", server.size,
        "local", live.length,
        "missing", missing.length
      )
      setFolderLastError(folder.id, `guard:${guard.reason}`)
      ctx.emit({
        type: "guard",
        accountId: ctx.accountId,
        folderId: folder.id,
        folder: folder.path,
        reason: guard.reason,
        known: live.length,
        missing: missing.length
      })
    }
    const fresh: number[] = []
    for (const uid of server.keys()) {
      if (!local.has(uid)) fresh.push(uid)
    }
    if (fresh.length > 0) arrivals.push({ folder, uids: fresh.sort((a, b) => a - b) })
  }

  const vanishedByMessageId = new Map<string, LocalUidRow>()
  for (const row of vanished) {
    if (row.messageId) vanishedByMessageId.set(row.messageId, row)
  }
  const claimed = new Set<string>()
  let added = 0
  let moved = 0
  for (const arrival of arrivals) {
    if (ctx.stopped()) return
    // 无 UIDPLUS 的移动：目标箱等认领，源箱等回滚（MOVE 实际失败时服务器仍能看到它）
    const pendingTarget = new Map<string, PendingMove>()
    for (const row of pendingMovesForTarget(arrival.folder.id)) {
      if (row.rfcMessageId) pendingTarget.set(row.rfcMessageId, row)
    }
    const pendingSource = new Map<string, PendingMove>()
    for (const row of pendingMovesForSource(arrival.folder.id)) {
      if (row.rfcMessageId) pendingSource.set(row.rfcMessageId, row)
    }
    const lock = await client.getMailboxLock(arrival.folder.path)
    try {
      for (let offset = 0; offset < arrival.uids.length; offset += RECONCILE_FETCH) {
        const chunk = arrival.uids.slice(offset, offset + RECONCILE_FETCH)
        let batch: IncomingMessage[] = []
        const bodyItems: { uid: number; structure?: MessageStructureObject }[] = []
        const newUids: number[] = []
        const flush = () => {
          if (batch.length === 0) return
          added += saveIncomingWithCarry(arrival.folder.id, batch)
          batch = []
        }
        for await (const message of client.fetch(chunk.join(","), HEADER_QUERY, { uid: true })) {
          if (ctx.stopped()) break
          const incoming = toIncoming(message)
          const claimPending = (pending: PendingMove | undefined): boolean => {
            if (!pending || claimed.has(pending.messageId)) return false
            try {
              // 保留本地已读/星标：pending 期间用户可能刚改过，服务器的旧标志不能盖回来
              moveMessageRow(pending.messageId, arrival.folder.id, incoming.uid)
              claimed.add(pending.messageId)
              deletePendingMove(pending.messageId)
              moved += 1
              return true
            } catch (error) {
              logger.error("[sync] claim pending move failed", String(error))
              return false
            }
          }
          if (incoming.messageId) {
            // 源箱还能看到：移动没成功，把本地行搬回源箱
            if (claimPending(pendingSource.get(incoming.messageId))) continue
            // 目标箱看到了：回填真实 UID
            if (claimPending(pendingTarget.get(incoming.messageId))) continue
          }
          const previous = incoming.messageId ? vanishedByMessageId.get(incoming.messageId) : undefined
          if (previous && !claimed.has(previous.id)) {
            // 同一封邮件换了文件夹：认领本地旧行，正文/附件/已读态全部保留
            try {
              moveMessageRow(previous.id, arrival.folder.id, incoming.uid, {
                isRead: incoming.isRead,
                isFlagged: incoming.isFlagged
              })
              claimed.add(previous.id)
              moved += 1
            } catch (error) {
              logger.error("[sync] claim moved message failed", String(error))
              batch.push(incoming)
              bodyItems.push({ uid: incoming.uid, structure: message.bodyStructure })
            }
          } else {
            batch.push(incoming)
            bodyItems.push({ uid: incoming.uid, structure: message.bodyStructure })
            newUids.push(incoming.uid)
          }
          if (batch.length >= BATCH_SIZE) flush()
        }
        flush()
        if (newUids.length > 0) ctx.trackArrivals?.(arrival.folder.id, newUids)
        await ctx.fetchBodies(arrival.folder.id, bodyItems)
      }
      // 这轮没认领的 pending 记一次尝试，便于诊断“一直没认领”
      bumpPendingMoves(arrival.folder.id)
    } finally {
      lock.release()
    }
    if (added > 0) {
      ctx.emit({ type: "messages", accountId: ctx.accountId, folderId: arrival.folder.id, added })
    }
  }

  const expired = vanished.filter((row) => !claimed.has(row.id)).map((row) => row.id)
  if (expired.length > 0) {
    dropMessageCaches(expired)
    deleteMessageRows(expired)
  }

  let flagged = 0
  /** 这条日志只在真有修正时打；带上原因和样本，才能区分「手机改的」与「本地推不上去」。 */
  const flagSamples: string[] = []
  for (const folder of folders) {
    const server = serverIndex.get(folder.id)
    if (!server) continue
    const local = folderUidIndex(folder.id)
    for (const [uid, seen] of server) {
      const row = local.get(uid)
      if (!row) continue
      if (ctx.pendingFlag(folder.id, uid)) continue
      const isRead = seen ? 1 : 0
      if (row.isRead !== isRead) {
        setReadById(row.id, seen)
        flagged += 1
        if (flagSamples.length < 8) flagSamples.push(`${folder.path}#${uid}`)
      }
    }
    const meta = serverMeta.get(folder.id)
    if (meta) {
      updateFolderCursor(folder.id, {
        uidValidity: meta.uidValidity,
        uidNext: meta.uidNext,
        lastSyncedUid: Math.max(folder.lastSyncedUid, meta.maxUid)
      })
    }
    updateFolderCounts(folder.id, countFolder(folder.id))
  }

  // 这一轮真正扫过且成功收尾的文件夹才更新快照：中途抛错时 next 轮会重新扫
  opts.markScanned(
    targets.map((folder) => folder.id).filter((id) => opts.statusOf(id) !== undefined)
  )

  // 只删文件夹时 added/moved/flagged 全是 0，但 UI 必须收到事件才会重拉侧栏，
  // 否则启动瞬间取到的旧文件夹清单会一直挂在界面上。
  if (added > 0 || moved > 0 || expired.length > 0 || flagged > 0 || foldersRemoved > 0) {
    logger.info(
      "[sync] reconcile",
      ctx.accountEmail,
      "reason", opts.reason,
      "added", added,
      "moved", moved,
      "removed", expired.length,
      "flags", flagged,
      ...(flagSamples.length > 0 ? ["samples", flagSamples] : [])
    )
    ctx.emit({
      type: "reconcile",
      accountId: ctx.accountId,
      added,
      removed: expired.length,
      moved,
      flags: flagged,
      folders: foldersRemoved
    })
  }
}
