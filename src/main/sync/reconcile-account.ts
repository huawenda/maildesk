/**
 * 账户级双向对账编排：决定何时刷新文件夹树、何时做深度扫描、合并浅对账快照，
 * 扫描/认领/删除/回写细节见 sync/reconcile.ts。
 */
import type { ImapFlow, MessageStructureObject } from "imapflow"
import type { Account, SyncEvent } from "@shared/types"
import { logger } from "../log"
import { listFolders } from "../db/folders"
import { settlePendingMoves } from "../db/messages"
import { finishSyncPass, startSyncPass } from "../db/sync-state"
import { reconcileFolders } from "./reconcile"

const DEBUG = Boolean(process.env.MAILDESK_SYNC_DEBUG)
/** 文件夹树（LIST + STATUS + 增删）多久刷一次；对账的其余轮次只问收件箱。 */
const FOLDER_REFRESH_INTERVAL = 15 * 60_000

export interface ReconcileAccountOptions {
  account: Account
  client(): ImapFlow | null
  stopped(): boolean
  emit(event: SyncEvent): void
  flushFlags(): Promise<void>
  refreshFolders(): Promise<{ added: number; removed: number }>
  refreshInboxStatus(): Promise<void>
  lastFolderRefreshAt(): number
  isDeepRound(): boolean
  markRound(): void
  folderStatus(): Map<string, string>
  previousSnapshot(folderId: string): string | undefined
  pendingFlag(folderId: string, uid: number): boolean
  fetchBodies(
    folderId: string,
    items: { uid: number; structure?: MessageStructureObject }[]
  ): Promise<void>
  trackArrivals(folderId: string, uids: number[]): void
  markScanned(folderIds: string[]): void
}

export async function reconcileAccount(opts: ReconcileAccountOptions, reason: string): Promise<void> {
  const passId = startSyncPass({
    accountId: opts.account.id,
    folderId: "",
    kind: "reconcile",
    mode: "full"
  })
  let passError: string | undefined
  try {
    // 先推本地待发的已读态，再拿 STATUS：否则刚推上去的已读会把快照立刻弄脏
    await opts.flushFlags()
    // 文件夹树（LIST + STATUS + 增删）每 15 分钟、手动同步或进程首轮才刷新；
    // 其余轮次只问收件箱 STATUS，避免每 3 分钟给每个箱子都发一遍 STATUS。
    const treeDue =
      reason === "manual" ||
      opts.lastFolderRefreshAt() === 0 ||
      Date.now() - opts.lastFolderRefreshAt() >= FOLDER_REFRESH_INTERVAL
    const folderChange = treeDue ? await opts.refreshFolders() : null
    const foldersRemoved = folderChange?.removed ?? 0
    if (!treeDue) await opts.refreshInboxStatus()
    const deep = opts.isDeepRound()
    opts.markRound()
    // 只对已经同步过的文件夹对账；全新文件夹交给 syncFolder 建立游标
    const folders = listFolders(opts.account.id).filter(
      (folder) => folder.enabled && folder.uidValidity !== null
    )
    // pending_move 的合并只看本地库：浅对账可能整轮跳过（STATUS 没变），
    // 不能把修复逻辑留到 reconcileFolders 里，否则重复行会一直挂着。
    for (const folder of folders) {
      const settled = settlePendingMoves(folder.id)
      if (settled > 0) logger.info("[sync] pending move settled", opts.account.email, folder.path, settled)
    }
    const statuses = opts.folderStatus()
    const targets = folders.filter((folder) => {
      if (deep) return true
      const current = statuses.get(folder.id)
      const previous = opts.previousSnapshot(folder.id)
      // 拿不到 STATUS 快照时保守地照常扫描
      return !current || current !== previous
    })
    if (DEBUG && targets.length < folders.length) {
      logger.info("[sync] reconcile shallow", opts.account.email, `${targets.length}/${folders.length}`)
    }
    if (targets.length === 0) {
      // 只删了文件夹时没有 UID 需要扫，但侧栏必须收到信号重拉清单
      if (foldersRemoved > 0) {
        logger.info("[sync] reconcile " + reason, opts.account.email, "folders removed", foldersRemoved)
        opts.emit({
          type: "reconcile",
          accountId: opts.account.id,
          added: 0,
          removed: 0,
          moved: 0,
          flags: 0,
          folders: foldersRemoved
        })
      }
      return
    }
    await reconcileFolders(
      {
        accountId: opts.account.id,
        accountEmail: opts.account.email,
        client: () => opts.client(),
        stopped: () => opts.stopped(),
        pendingFlag: (folderId, uid) => opts.pendingFlag(folderId, uid),
        fetchBodies: (folderId, items) => opts.fetchBodies(folderId, items),
        trackArrivals: (folderId, uids) => opts.trackArrivals(folderId, uids),
        emit: (event) => opts.emit(event)
      },
      {
        folders,
        targets,
        foldersRemoved,
        reason,
        statusOf: (folderId) => statuses.get(folderId),
        markScanned: (folderIds) => opts.markScanned(folderIds)
      }
    )
  } catch (error) {
    passError = error instanceof Error ? error.message : String(error)
    logger.error("[sync] reconcile failed", opts.account.email, reason, String(error))
  } finally {
    finishSyncPass(passId, { reason }, passError)
  }
}
