/**
 * 「同步状态」面板用的只读快照：只读内存与本地库，不发起任何 IMAP 请求。
 */
import type {
  Account,
  AccountSyncSnapshot,
  FirstSyncSnapshot,
  SyncState
} from "@shared/types"
import { listFolders } from "../db/folders"
import { countMessagesNeedingBody } from "../db/message-body"
import { countPendingMovesForAccount } from "../db/pending"
import { folderSyncStates, recentSyncPassSummaries } from "../db/sync-state"

export interface SnapshotState {
  account: Account
  state: SyncState
  folderPath?: string
  error?: string
  startedAt?: number
  lastSyncAt?: number
  progress?: { folder: string; fetched: number; total: number }
  bodiesProgress?: { done: number; total: number } | null
  backfilling: boolean
  backfillProgress: { folderId: string; done: number; total: number } | null
  reconciling: boolean
  pendingTasks: number
  pendingFlags: number
  archiving: boolean
  emptying: boolean
  firstSync: FirstSyncSnapshot | null
  nextPollAt?: number
  nextReconcileAt?: number
  nextRetryAt?: number
  serverCounts: Map<string, number>
  lastFolderSyncAt: Map<string, number>
}

export function buildSyncSnapshot(s: SnapshotState): AccountSyncSnapshot {
  const folders = listFolders(s.account.id)
  const enabled = folders.filter((folder) => folder.enabled)
  const syncStates = folderSyncStates(s.account.id)
  let localMessages = 0
  let unread = 0
  for (const folder of enabled) {
    localMessages += folder.totalCount
    unread += folder.unreadCount
  }
  return {
    accountId: s.account.id,
    email: s.account.email,
    displayName: s.account.displayName,
    host: s.account.imapHost,
    port: s.account.imapPort,
    security: s.account.security,
    state: s.state,
    folder: s.folderPath,
    error: s.error,
    startedAt: s.startedAt,
    lastSyncAt: s.lastSyncAt,
    progress: s.progress,
    bodies: s.bodiesProgress ?? undefined,
    backfilling: s.backfilling,
    reconciling: s.reconciling,
    pendingTasks: s.pendingTasks,
    pendingFlags: s.pendingFlags,
    pendingMoves: countPendingMovesForAccount(s.account.id),
    archiving: s.archiving,
    emptying: s.emptying,
    recentPasses: recentSyncPassSummaries(s.account.id),
    firstSync: s.firstSync,
    nextPollAt: s.nextPollAt,
    nextReconcileAt: s.nextReconcileAt,
    nextRetryAt: s.nextRetryAt,
    totals: {
      enabledFolders: enabled.length,
      localMessages,
      unread,
      missingBody: countMessagesNeedingBody(s.account.id)
    },
    folders: folders.map((folder) => {
      const state = syncStates.get(folder.id)
      return {
        id: folder.id,
        path: folder.path,
        name: folder.name,
        role: folder.role,
        enabled: folder.enabled,
        localCount: folder.totalCount,
        unreadCount: folder.unreadCount,
        serverCount: s.serverCounts.get(folder.id) ?? null,
        lastSyncedUid: folder.lastSyncedUid,
        uidNext: folder.uidNext,
        backfillUid: folder.backfillUid,
        backfill:
          s.backfillProgress?.folderId === folder.id
            ? { done: s.backfillProgress.done, total: s.backfillProgress.total }
            : null,
        busy:
          s.state === "fetching" && s.folderPath === folder.path
            ? "fetching"
            : s.backfillProgress?.folderId === folder.id
              ? "backfilling"
              : null,
        lastSyncAt: s.lastFolderSyncAt.get(folder.id) ?? null,
        syncMode: state?.mode ?? null,
        lastScanAt: state?.lastScanAt ?? null,
        lastError: state?.lastError ?? null,
        highestModseq: state?.highestModseq ?? null,
        syncEpoch: state?.syncEpoch ?? 0
      }
    })
  }
}
