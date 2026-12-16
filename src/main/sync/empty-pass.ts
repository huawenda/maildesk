/**
 * 清空文件夹（服务器 + 本地永久删除）执行：按批删服务器 UID、复查剩余、再分批删本地行并上报进度。
 * 连接、事件抑制与状态回写通过 `EmptyPassContext` 注入。
 */
import type { ImapFlow } from "imapflow"
import { ipcError } from "@shared/errors"
import type { Account, FolderEmptyProgress } from "@shared/types"
import { logger } from "../log"
import { getFolder, resetBackfillUid, updateFolderCounts, updateFolderCursor } from "../db/folders"
import {
  countFolder,
  deleteMessages as deleteMessageRows,
  messageIdsInFolder,
  messageLocators
} from "../db/messages"
import { clearFolderCarry } from "../db/carry"
import {
  clearFolderSyncError,
  finishSyncPass,
  setFolderLastError,
  startSyncPass
} from "../db/sync-state"
import { dropMessageCaches } from "../attachments"

/** 清空文件夹时服务器/本地每批处理的 UID/行数，批间让出事件循环并上报进度。 */
export const EMPTY_BATCH = 500

export interface EmptyPassContext {
  account: Account
  client(): ImapFlow | null
  ensureConnected(): Promise<void>
  stopped(): boolean
  shouldStop(): boolean
  withoutServerEvents<T>(fn: () => Promise<T>): Promise<T>
  forgetPendingFlags(folderId: string, uids?: number[]): void
  emitEmptyProgress(progress: FolderEmptyProgress): void
  emitMessages(folderId: string): void
  onFolderSynced(folderId: string): void
}

async function fetchAllServerUids(client: ImapFlow): Promise<number[]> {
  const uids: number[] = []
  for await (const message of client.fetch("1:*", { uid: true }, { uid: true })) {
    if (typeof message.uid === "number") uids.push(message.uid)
  }
  return uids
}

/** 只拉一组 UID 的复查（清空文件夹按批验证）。 */
async function fetchSomeServerUids(client: ImapFlow, uids: number[]): Promise<number[]> {
  if (uids.length === 0) return []
  const left: number[] = []
  for await (const message of client.fetch(uids.join(","), { uid: true }, { uid: true })) {
    if (typeof message.uid === "number") left.push(message.uid)
  }
  return left
}

export async function runEmptyPass(
  ctx: EmptyPassContext,
  folderId: string
): Promise<{ deleted: number; failed: number; stopped?: boolean }> {
  const passId = startSyncPass({
    accountId: ctx.account.id,
    folderId: "",
    kind: "empty",
    mode: "full"
  })
  let passResult: { deleted: number; failed: number; stopped?: boolean } | null = null
  let passError: string | undefined
  try {
    const result = await (async () => {
      const folder = getFolder(folderId)
      if (!folder) throw ipcError("not-found", "folder")
      await ctx.ensureConnected()
      const client = ctx.client()
      if (!client) throw ipcError("network", "未连接")
      const ids = messageIdsInFolder(folder.id)
      const locators = messageLocators(ids)
      const lock = await client.getMailboxLock(folder.path)
      let remaining: number[] | null = null
      let serverBefore = 0
      try {
        const mailbox = client.mailbox
        if (!mailbox) return { deleted: 0, failed: ids.length }
        const uids = await fetchAllServerUids(client)
        serverBefore = uids.length
        const left = new Set<number>()
        let processed = 0
        ctx.emitEmptyProgress({
          folderId: folder.id,
          phase: "server",
          done: 0,
          total: serverBefore,
          deleted: 0,
          failed: 0
        })
        let offset = 0
        for (; offset < uids.length; offset += EMPTY_BATCH) {
          if (ctx.stopped()) break
          if (ctx.shouldStop()) break
          const chunk = uids.slice(offset, offset + EMPTY_BATCH)
          await ctx.withoutServerEvents(async () => {
            // imapflow 的 messageDelete 失败返回 false 不抛异常
            const ok = await client.messageDelete(chunk.join(","), { uid: true })
            if (!ok) logger.warn("[sync] empty batch delete returned false", folder.path)
            let pending = await fetchSomeServerUids(client, chunk)
            for (const uid of pending) {
              const one = await client.messageDelete(String(uid), { uid: true })
              if (!one) {
                const still = await client.fetchOne(String(uid), { flags: true }, { uid: true })
                if (still) logger.error("[sync] empty retry left", folder.path, uid)
              }
            }
            // 以复查结果为准，仍存在的留给最后统计
            pending = await fetchSomeServerUids(client, chunk)
            for (const uid of pending) left.add(uid)
          })
          processed += chunk.length
          ctx.emitEmptyProgress({
            folderId: folder.id,
            phase: "server",
            done: processed,
            total: serverBefore,
            deleted: serverBefore - left.size,
            failed: left.size
          })
        }
        if (ctx.shouldStop()) {
          // 还没处理的 UID 仍然留在服务器上，算进剩余，本地行保留
          for (let index = offset; index < uids.length; index += 1) left.add(uids[index])
        }
        remaining = [...left]
        if (remaining.length === 0) {
          const uidNext = Math.max(Number(mailbox.uidNext), folder.uidNext ?? 0)
          updateFolderCursor(folder.id, {
            uidValidity: Number(mailbox.uidValidity),
            uidNext,
            lastSyncedUid: Math.max(0, uidNext - 1)
          })
        }
      } catch (error) {
        setFolderLastError(folder.id, `清空失败：${error instanceof Error ? error.message : String(error)}`)
        logger.error("[sync] empty folder failed", folder.path, String(error))
        // 失败时尽量再核一次服务器；核不出来就不动本地，避免误删
        try {
          remaining = await fetchAllServerUids(client)
        } catch {
          return { deleted: 0, failed: ids.length }
        }
      } finally {
        lock.release()
      }

      if (remaining === null) return { deleted: 0, failed: ids.length }
      const remainingSet = new Set(remaining)
      const targetIds =
        remaining.length > 0
          ? locators.filter((item) => item.uid < 1 || !remainingSet.has(item.uid)).map((item) => item.id)
          : ids
      dropMessageCaches(targetIds)
      // 本地删行分批，批间让出事件循环（每行都触发 FTS 删除触发器）
      let done = 0
      ctx.emitEmptyProgress({
        folderId: folder.id,
        phase: "local",
        done: 0,
        total: targetIds.length,
        deleted: done,
        failed: remaining.length
      })
      for (let offset = 0; offset < targetIds.length; offset += 800) {
        if (ctx.shouldStop()) break
        const slice = targetIds.slice(offset, offset + 800)
        deleteMessageRows(slice)
        done += slice.length
        ctx.emitEmptyProgress({
          folderId: folder.id,
          phase: "local",
          done,
          total: targetIds.length,
          deleted: done,
          failed: remaining.length
        })
        await new Promise<void>((resolve) => setImmediate(resolve))
      }

      if (remaining.length > 0) {
        ctx.forgetPendingFlags(
          folder.id,
          locators
            .filter((item) => item.uid >= 1 && !remainingSet.has(item.uid))
            .map((item) => item.uid)
        )
        if (!ctx.shouldStop()) {
          setFolderLastError(folder.id, `清空未完成：服务器上仍有 ${remaining.length} 封`)
          logger.error("[sync] empty folder left", remaining.length, "on server", folder.path)
        }
      } else {
        clearFolderSyncError(folder.id)
        clearFolderCarry(folder.id)
        ctx.forgetPendingFlags(folder.id)
        resetBackfillUid(folder.id)
        ctx.onFolderSynced(folder.id)
      }
      const result = {
        deleted: remaining.length > 0 ? targetIds.length : Math.max(ids.length, serverBefore),
        failed: remaining.length
      }
      updateFolderCounts(folder.id, countFolder(folder.id))
      ctx.emitMessages(folder.id)
      return result
    })()
    passResult = result
    return ctx.shouldStop() ? { ...result, stopped: true } : result
  } catch (error) {
    passError = error instanceof Error ? error.message : String(error)
    throw error
  } finally {
    finishSyncPass(passId, passResult ?? { reason: "empty" }, passError)
  }
}
