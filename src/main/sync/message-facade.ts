/**
 * 引擎对外消息操作的实现部分：已读推送登记、移动、整箱已读、本地变更后的计数刷新，
 * 以及让 INBOX 保持选中进入 IDLE。连接、队列与事件由 SyncEngine 注入。
 */
import type { ImapFlow } from "imapflow"
import { ipcError } from "@shared/errors"
import { logger } from "../log"
import type { Folder, SyncEvent } from "@shared/types"
import { getFolder, updateFolderCounts } from "../db/folders"
import { countFolder, markFolderReadRows, messageLocators } from "../db/messages"
import { getFolderSyncFacts, upsertPendingFlag } from "../db/sync-state"
import { serverCaps } from "./condstore"
import { moveByFolder as moveByFolderOp, type MessageOpsContext } from "./message-ops"

export interface MarkReadOptions {
  accountId: string
  pendingFlags: Map<string, boolean>
  ensureConnected(): Promise<void>
  flushFlags(): Promise<void>
}

export async function markRead(opts: MarkReadOptions, ids: string[], read: boolean): Promise<void> {
  const locators = messageLocators(ids)
  for (const locator of locators) {
    // 归档邮件服务器上没有 UID；负数 UID 是无 UIDPLUS 移动的 pending 行，
    // 目标文件夹认领后会回填真实 UID，这一轮先只改本地
    if (locator.archivedAt !== null || locator.uid < 1) continue
    const key = locator.folderId + ":" + String(locator.uid)
    opts.pendingFlags.set(key, read)
    // 先落库再联网：进程在 flush 之前退出，重启后仍会把这次已读推上去
    upsertPendingFlag(opts.accountId, locator.folderId, locator.uid, read)
  }
  // 全是本地归档邮件时不联网；本地已读态由 IPC 层直接写库
  if (!locators.some((locator) => locator.archivedAt === null && locator.uid >= 1)) return
  await opts.ensureConnected()
  await opts.flushFlags()
}

export interface MoveMessagesOptions {
  ensureConnected(): Promise<void>
  opsContext(): MessageOpsContext
  afterLocalChange(folderIds: string[]): void
}

export async function moveMessages(
  opts: MoveMessagesOptions,
  ids: string[],
  targetFolderId: string
): Promise<{ moved: number; failed: number }> {
  const target = getFolder(targetFolderId)
  if (!target) throw ipcError("not-found", "folder")
  const locators = messageLocators(ids)
  // 只有服务器上还有副本的邮件才需要联网；归档邮件只在本地换文件夹
  if (locators.some((item) => item.archivedAt === null)) await opts.ensureConnected()
  const result = await moveByFolderOp(opts.opsContext(), locators, target)
  opts.afterLocalChange(locators.map((item) => item.folderId).concat(target.id))
  return result
}

export interface MarkFolderReadOptions {
  ensureConnected(): Promise<void>
  client(): ImapFlow | null
  withoutServerEvents<T>(fn: () => Promise<T>): Promise<T>
  afterLocalChange(folderIds: string[]): void
}

export async function markFolderRead(
  opts: MarkFolderReadOptions,
  folderId: string
): Promise<{ updated: number }> {
  const folder = getFolder(folderId)
  if (!folder) throw ipcError("not-found", "folder")
  await opts.ensureConnected()
  const client = opts.client()
  if (!client) throw ipcError("network", "未连接")
  const updated = countFolder(folder.id).unread
  const lock = await client.getMailboxLock(folder.path)
  try {
    const mailbox = client.mailbox
    if (mailbox && Number(mailbox.exists ?? 0) > 0) {
      // 整箱 STORE 会为每封触发 flags 事件；本地下面一次性标完，事件无需再逐封处理
      await opts.withoutServerEvents(() => client.messageFlagsAdd("1:*", ["\\Seen"], { uid: false }))
    }
  } finally {
    lock.release()
  }
  markFolderReadRows(folder.id)
  updateFolderCounts(folder.id, countFolder(folder.id))
  opts.afterLocalChange([folder.id])
  return { updated }
}

export interface AfterLocalChangeOptions {
  accountId: string
  emit(event: SyncEvent): void
}

/** 本地改完之后刷新计数并通知界面重拉列表（added 为 0，不触发通知气泡）。 */
export function afterLocalChange(opts: AfterLocalChangeOptions, folderIds: string[]): void {
  for (const folderId of new Set(folderIds)) {
    const folder = getFolder(folderId)
    if (!folder) continue
    updateFolderCounts(folder.id, countFolder(folder.id))
  }
  opts.emit({ type: "messages", accountId: opts.accountId, folderId: "", added: 0 })
}

export interface OpenInboxOptions {
  client(): ImapFlow | null
  inboxFolder(): Folder | undefined
}

/** 让 INBOX 保持选中，imapflow 才会自动进入 IDLE 并在新邮件时派发 exists。 */
export async function openInboxForIdle(opts: OpenInboxOptions): Promise<void> {
  const client = opts.client()
  const inbox = opts.inboxFolder()
  if (!client || !inbox) return
  try {
    // 重连/首次进入 IDLE 时带上 QRESYNC 基线：离线期间的删除与已读在 SELECT
    // 阶段就以事件补齐；已经选中的邮箱 imapflow 会忽略这些参数，不会重复 SELECT。
    const facts = getFolderSyncFacts(inbox.id)
    const caps = serverCaps(client)
    const options =
      facts?.highestModseq &&
      facts.uidValidity !== null &&
      facts.lastSyncedUid > 0 &&
      caps.qresync
        ? { changedSince: BigInt(facts.highestModseq), uidValidity: BigInt(facts.uidValidity) }
        : undefined
    await client.mailboxOpen(inbox.path, options)
  } catch (error) {
    logger.error("[sync] mailboxOpen inbox failed", String(error))
  }
}
