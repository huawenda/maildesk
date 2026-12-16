/**
 * 归档轮次执行：按账户规则跑一轮 `runArchive`，写回结果、推进 sync_pass 与界面事件。
 * 连接、队列与删服务器副本由 SyncEngine 注入。
 */
import type { ImapFlow } from "imapflow"
import type { Account, ArchiveProgress, SyncEvent } from "@shared/types"
import { ensureArchiveFolder, listFolders, listLocalFolders, updateFolderCounts } from "../db/folders"
import { countFolder } from "../db/messages"
import { getArchiveRule, recordArchiveRun } from "../db/archive"
import { finishSyncPass, startSyncPass } from "../db/sync-state"
import { type CachedAttachment } from "../attachments"
import { runArchive, type ArchiveRunOutcome } from "./archive"
import type { Folder } from "@shared/types"

export interface ArchivePassContext {
  account: Account
  client(): ImapFlow | null
  ensureConnected(): Promise<void>
  stopped(): boolean
  fetchBodyNow(messageId: string): Promise<boolean>
  downloadAttachment(messageId: string, attachmentId: string): Promise<CachedAttachment | null>
  deleteServerCopy(folder: Folder, uid: number): Promise<void>
  shouldStop(): boolean
  forgetPendingFlag(folderId: string, uid: number): void
  onProgress(progress: ArchiveProgress): void
  onArchived(event: Extract<SyncEvent, { type: "archive" }>): void
  openInboxForIdle(): Promise<void>
}

export async function runArchivePass(ctx: ArchivePassContext): Promise<ArchiveRunOutcome> {
  const rule = getArchiveRule(ctx.account.id)
  const passId = startSyncPass({
    accountId: ctx.account.id,
    folderId: "",
    kind: "archive",
    mode: "full"
  })
  let outcome: ArchiveRunOutcome | null = null
  let passError: string | undefined
  try {
    await ctx.ensureConnected()
    outcome = await runArchive(
      {
        accountId: ctx.account.id,
        accountEmail: ctx.account.email,
        client: () => ctx.client(),
        ensureConnected: () => ctx.ensureConnected(),
        stopped: () => ctx.stopped(),
        ensureBody: (messageId) => ctx.fetchBodyNow(messageId),
        cacheAttachment: async (messageId, attachmentId) => {
          const cached = await ctx.downloadAttachment(messageId, attachmentId)
          return cached !== null
        },
        deleteServerCopy: (folder, uid) => ctx.deleteServerCopy(folder, uid),
        shouldStop: () => ctx.shouldStop(),
        // 归档行已搬到本地账户：源 UID 的待推送已读状态不再有意义
        onArchived: (_messageId, folderId, uid) => {
          ctx.forgetPendingFlag(folderId, uid)
        }
      },
      rule,
      {
        limit: rule.batchSize,
        // 按账户归档：每个 IMAP 账户在 MailDesk 下有自己的固定归档文件夹（迁移 v25 / 首次运行时创建）
        targetFolderId: ensureArchiveFolder(ctx.account).id,
        onProgress: (progress) => ctx.onProgress({ accountId: ctx.account.id, ...progress })
      }
    )
    recordArchiveRun(ctx.account.id, {
      at: outcome.at,
      archived: outcome.archived,
      skipped: outcome.skipped,
      failed: outcome.failed
    })
    if (outcome.archived > 0) {
      // 列表要刷新「仅本地」徽标与未读角标
      ctx.onArchived({
        type: "archive",
        accountId: ctx.account.id,
        archived: outcome.archived,
        skipped: outcome.skipped,
        failed: outcome.failed,
        ...(outcome.halted ? { stopped: true } : {})
      })
      for (const folder of [...listFolders(ctx.account.id), ...listLocalFolders()]) {
        updateFolderCounts(folder.id, countFolder(folder.id))
      }
    }
    return outcome
  } catch (error) {
    passError = error instanceof Error ? error.message : String(error)
    throw error
  } finally {
    finishSyncPass(
      passId,
      outcome
        ? {
            archived: outcome.archived,
            skipped: outcome.skipped,
            failed: outcome.failed,
            elapsedMs: Date.now() - outcome.at
          }
        : { reason: "archive" },
      passError
    )
    // 归档逐封拿过 mailbox lock，最后选中的可能是自建文件夹：切回 INBOX，
    // 否则 IDLE 会挂错箱，新邮件要等 60s 轮询（2026-12-14 审计）。
    await ctx.openInboxForIdle()
  }
}

