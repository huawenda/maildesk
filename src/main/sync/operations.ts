/**
 * 消息/文件夹操作编排：把本地库与各账户引擎按来源/目标组合起来
 * （跨账户移动与复制、本地账户回收站、整箱操作、归档规则与立即归档、正文懒加载）。
 */
import { ipcError } from "@shared/errors"
import type { ArchivePreview, ArchiveResult, ArchiveRule, ArchiveState } from "@shared/types"
import { logger } from "../log"
import { getAccount } from "../db/accounts"
import {
  ensureArchiveFolder,
  getFolder,
  listFolders,
  LOCAL_ACCOUNT_ID,
  updateFolderCounts
} from "../db/folders"
import {
  archivePreview as queryArchivePreview,
  countFolder,
  deleteMessages as deleteMessageRows,
  deleteMessagesInFolderChunk,
  duplicateMessage,
  getMessageAttachments,
  messageIdsInFolder,
  messageLocators,
  moveMessageRow,
  nextLocalUid
} from "../db/messages"
import { getMessageLocator } from "../db/message-body"
import { getArchiveRule, saveArchiveRule } from "../db/archive"
import {
  attachmentCachePath,
  cachedFile,
  copyAttachmentCache,
  dropMessageCaches
} from "../attachments"
import { getEngine } from "./engine-registry"
import { emitSync } from "./events"
import { broadcast } from "./broadcast"

function accountIdOfMessage(messageId: string): string | null {
  const locator = getMessageLocator(messageId)
  const folder = getFolder(locator.folderId)
  return folder ? folder.accountId : null
}

/** 把一批邮件按所属账户分组：多账户时各走各的引擎，不能混在一个连接里。 */
function groupByAccount(messageIds: string[]): Map<string, string[]> {
  const groups = new Map<string, string[]>()
  for (const id of messageIds) {
    let accountId: string | null = null
    try {
      accountId = accountIdOfMessage(id)
    } catch {
      accountId = null
    }
    if (!accountId) continue
    const list = groups.get(accountId)
    if (list) list.push(id)
    else groups.set(accountId, [id])
  }
  return groups
}

/** 已读态推送：失败不抛错，留在引擎队列里等下次对账前补发。 */
export function markReadRemote(ids: string[], read: boolean): void {
  for (const [accountId, group] of groupByAccount(ids)) {
    const engine = getEngine(accountId)
    if (!engine) continue
    void engine.markRead(group, read).catch((error) => {
      logger.error("[sync] push read state failed", accountId, String(error))
    })
  }
}

/** 本地发起的移动：目标文件夹决定账户，跨账户的邮件直接算失败。 */
export async function moveMessages(
  ids: string[],
  targetFolderId: string
): Promise<{ moved: number; failed: number }> {
  const target = getFolder(targetFolderId)
  if (!target) throw ipcError("not-found", "folder")

  const rows = messageLocators(ids).flatMap((row) => {
    const folder = getFolder(row.folderId)
    return folder ? [{ row, folder }] : []
  })

  const localToLocal: typeof rows = []
  const localToServer: typeof rows = []
  const serverToLocal: typeof rows = []
  const serverToServer: typeof rows = []
  for (const item of rows) {
    if (item.folder.local && target.local) localToLocal.push(item)
    else if (item.folder.local) localToServer.push(item)
    else if (target.local) serverToLocal.push(item)
    else serverToServer.push(item)
  }

  let moved = 0
  let failed = ids.length - rows.length

  // 本地 → 本地：直接改行，合成负数 UID
  if (localToLocal.length > 0) {
    const touched = new Set<string>()
    for (const { row, folder } of localToLocal) {
      if (row.folderId === target.id) continue
      try {
        moveMessageRow(row.id, target.id, nextLocalUid(target.id))
        touched.add(folder.id)
        moved += 1
      } catch (error) {
        failed += 1
        logger.error("[sync] move local folder failed", row.id, String(error))
      }
    }
    touched.add(target.id)
    for (const folderId of touched) updateFolderCounts(folderId, countFolder(folderId))
    if (moved > 0) emitSync({ type: "messages", accountId: LOCAL_ACCOUNT_ID, folderId: "", added: 0 })
  }

  // 本地 → 服务器：按目标账户 APPEND
  if (localToServer.length > 0) {
    const engine = getEngine(target.accountId)
    if (!engine) {
      failed += localToServer.length
    } else {
      const result = await engine.moveToServerFolder(localToServer.map((item) => item.row.id), target.id)
      moved += result.moved
      failed += result.failed
    }
  }

  // 服务器 → 本地：按来源账户归档式移动（先缓存再删服务器副本）
  if (serverToLocal.length > 0) {
    const groups = new Map<string, string[]>()
    for (const { row, folder } of serverToLocal) {
      const list = groups.get(folder.accountId)
      if (list) list.push(row.id)
      else groups.set(folder.accountId, [row.id])
    }
    for (const [accountId, groupIds] of groups) {
      const engine = getEngine(accountId)
      if (!engine) {
        failed += groupIds.length
        continue
      }
      try {
        const result = await engine.moveToLocalFolder(groupIds, target.id)
        moved += result.moved
        failed += result.failed
      } catch (error) {
        failed += groupIds.length
        logger.error("[sync] move to local failed", accountId, String(error))
      }
    }
  }

  // 服务器 → 服务器：沿用原来的 MOVE（跨账户的不支持）
  if (serverToServer.length > 0) {
    const engine = getEngine(target.accountId)
    if (!engine) {
      failed += serverToServer.length
    } else {
      const sameAccount = serverToServer
        .filter((item) => item.folder.accountId === target.accountId)
        .map((item) => item.row.id)
      const skipped = serverToServer.length - sameAccount.length
      const result = await engine.moveMessages(sameAccount, target.id)
      moved += result.moved
      failed += result.failed + skipped
    }
  }

  return { moved, failed }
}

/** 侧栏文件夹右键：全部标为已读（服务端一次性 STORE，本地一次性 SQL）。 */
export async function markFolderRead(folderId: string): Promise<{ updated: number }> {
  const folder = getFolder(folderId)
  if (!folder) throw ipcError("not-found", "folder")
  const engine = getEngine(folder.accountId)
  if (!engine) throw ipcError("network", "未连接")
  return engine.markFolderRead(folderId)
}

/** 侧栏文件夹右键：清空文件夹——把邮件全部移到「已删除」（可恢复），不永久删除。
 *  本地文件夹同样适用：移到 MailDesk 本地「已删除」（SQL 改行，不联网）。 */
export async function trashAllFolder(folderId: string): Promise<{ moved: number; failed: number }> {
  const folder = getFolder(folderId)
  if (!folder) throw ipcError("not-found", "folder")
  const trash = listFolders(folder.accountId).find((item) => item.role === "trash")
  if (!trash || trash.id === folder.id) {
    throw ipcError("unsupported", "这个账户没有可用的「已删除」文件夹")
  }
  const ids = messageIdsInFolder(folder.id)
  if (ids.length === 0) return { moved: 0, failed: 0 }
  return moveMessages(ids, trash.id)
}

/** 清空文件夹（服务器与本地永久删除）；邮箱管理页的「删除全部」仍用这个语义 */
export async function emptyFolder(folderId: string): Promise<{ deleted: number; failed: number }> {
  const folder = getFolder(folderId)
  if (!folder) throw ipcError("not-found", "folder")
  const engine = getEngine(folder.accountId)
  if (!engine) throw ipcError("network", "未连接")
  return engine.emptyFolder(folderId)
}

/** MailDesk 本地文件夹：永久清空只动本地库（行 + 附件缓存），分批让出事件循环。 */
export async function emptyLocalFolder(folderId: string): Promise<{ deleted: number; failed: number }> {
  const folder = getFolder(folderId)
  if (!folder || !folder.local) throw ipcError("not-found", "folder")
  const ids = messageIdsInFolder(folderId)
  dropMessageCaches(ids)
  let deleted = 0
  broadcast("foldersEmptyProgress", {
    folderId,
    phase: "local",
    done: 0,
    total: ids.length,
    deleted: 0,
    failed: 0
  })
  for (;;) {
    const rows = deleteMessagesInFolderChunk(folderId)
    if (rows === 0) break
    deleted += rows
    broadcast("foldersEmptyProgress", {
      folderId,
      phase: "local",
      done: deleted,
      total: ids.length,
      deleted,
      failed: 0
    })
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  updateFolderCounts(folderId, countFolder(folderId))
  // 附件管理页依赖 sync 事件刷新；本地清空不会走引擎，需要显式广播
  emitSync({ type: "messages", accountId: LOCAL_ACCOUNT_ID, folderId: "", added: 0 })
  return { deleted, failed: 0 }
}

/** 自动存档（本地归档）规则：读 / 存 / 预览 / 立即执行。 */
export function archiveRule(accountId: string): ArchiveRule {
  return getArchiveRule(accountId)
}

export function saveArchiveRuleForAccount(accountId: string, patch: Partial<ArchiveRule>): ArchiveRule {
  const rule = saveArchiveRule(accountId, patch)
  if (rule.enabled) {
    const account = getAccount(accountId)
    if (account) {
      ensureArchiveFolder(account)
      // 侧栏 MailDesk 分组刷新：新账户归档文件夹需要立刻出现
      emitSync({ type: "messages", accountId: LOCAL_ACCOUNT_ID, folderId: "", added: 0 })
    }
  }
  return rule
}

export function archivePreviewForAccount(
  accountId: string,
  rule: { months: number; scope: "inbox" | "all" }
): ArchivePreview {
  return queryArchivePreview(accountId, rule.months, rule.scope)
}

/** 归档安全点停止（当前一封结束就收尾）。 */
export function stopArchiveNow(accountId: string): boolean {
  return getEngine(accountId)?.stopArchiveNow() ?? false
}

/** 后台归档运行状态与当前进度（弹窗重开恢复显示）。 */
export function archiveStateForAccount(accountId: string): ArchiveState {
  return getEngine(accountId)?.archiveState() ?? { running: false, progress: null }
}

/** 清空文件夹安全点停止（当前一批结束就收尾）。 */
export function stopEmptyFolder(folderId: string): boolean {
  const folder = getFolder(folderId)
  if (!folder) return false
  return getEngine(folder.accountId)?.stopEmptyNow(folderId) ?? false
}

/** 手动「立即归档」：引擎负责排队、缓存正文与附件、删服务器副本 */
export async function runArchiveNow(accountId: string): Promise<ArchiveResult> {
  const engine = getEngine(accountId)
  if (!engine) throw ipcError("network", "账户未连接")
  const outcome = await engine.archiveNow()
  return {
    at: outcome.at,
    archived: outcome.archived,
    skipped: outcome.skipped,
    failed: outcome.failed,
    stopped: outcome.halted
  }
}

/** 复制邮件的目标文件夹决定账户；跨账户的服务器→服务器复制不支持。 */
export async function copyMessages(
  ids: string[],
  targetFolderId: string
): Promise<{ copied: number; failed: number }> {
  const target = getFolder(targetFolderId)
  if (!target) throw ipcError("not-found", "folder")

  const rows = messageLocators(ids).flatMap((row) => {
    const folder = getFolder(row.folderId)
    return folder ? [{ row, folder }] : []
  })
  const localToLocal: typeof rows = []
  const localToServer: typeof rows = []
  const serverToLocal: typeof rows = []
  const serverToServer: typeof rows = []
  for (const item of rows) {
    if (item.folder.local && target.local) localToLocal.push(item)
    else if (item.folder.local) localToServer.push(item)
    else if (target.local) serverToLocal.push(item)
    else serverToServer.push(item)
  }

  let copied = 0
  let failed = ids.length - rows.length

  // 本地 → 本地：复制行 + 复制附件缓存
  if (localToLocal.length > 0) {
    const touched = new Set<string>([target.id])
    for (const { row, folder } of localToLocal) {
      if (row.folderId === target.id) continue
      touched.add(folder.id)
      try {
        const attachments = getMessageAttachments(row.id)
        let missing = false
        for (const item of attachments) {
          if (item.cachedAt) continue
          const path = attachmentCachePath(row.id, item.id, item.filename ?? "附件")
          if (!(await cachedFile(path))) {
            missing = true
            break
          }
        }
        if (missing) throw new Error("附件缓存不完整")
        const duplicated = duplicateMessage(row.id, target.id, nextLocalUid(target.id), row.archivedAt ?? Date.now())
        for (const item of duplicated.attachments) {
          await copyAttachmentCache(row.id, item.fromId, item.filename, duplicated.id, item.toId)
        }
        copied += 1
      } catch (error) {
        failed += 1
        logger.error("[sync] copy local failed", row.id, String(error))
      }
    }
    for (const folderId of touched) updateFolderCounts(folderId, countFolder(folderId))
    if (copied > 0) emitSync({ type: "messages", accountId: LOCAL_ACCOUNT_ID, folderId: "", added: 0 })
  }

  // 本地 → 服务器：APPEND，并在本地保留一份镜像
  if (localToServer.length > 0) {
    const engine = getEngine(target.accountId)
    if (!engine) {
      failed += localToServer.length
    } else {
      const result = await engine.copyToServerFolder(localToServer.map((item) => item.row.id), target.id)
      copied += result.copied
      failed += result.failed
    }
  }

  // 服务器 → 本地：复制一份本地邮件（服务器源不动）
  if (serverToLocal.length > 0) {
    const groups = new Map<string, string[]>()
    for (const { row, folder } of serverToLocal) {
      const list = groups.get(folder.accountId)
      if (list) list.push(row.id)
      else groups.set(folder.accountId, [row.id])
    }
    for (const [accountId, groupIds] of groups) {
      const engine = getEngine(accountId)
      if (!engine) {
        failed += groupIds.length
        continue
      }
      try {
        const result = await engine.copyToLocalFolder(groupIds, target.id)
        copied += result.copied
        failed += result.failed
      } catch (error) {
        failed += groupIds.length
        logger.error("[sync] copy to local failed", accountId, String(error))
      }
    }
  }

  // 服务器 → 服务器：IMAP COPY（仅同账户）
  if (serverToServer.length > 0) {
    const engine = getEngine(target.accountId)
    if (!engine) {
      failed += serverToServer.length
    } else {
      const sameAccount = serverToServer
        .filter((item) => item.folder.accountId === target.accountId)
        .map((item) => item.row.id)
      failed += serverToServer.length - sameAccount.length
      const result = await engine.copyServerToServer(sameAccount, target.id)
      copied += result.copied
      failed += result.failed
    }
  }

  return { copied, failed }
}

/** 本地发起的删除：默认进垃圾箱，离线/没有垃圾箱时由引擎按永久删除处理。 */
export async function deleteMessages(
  ids: string[],
  permanent: boolean
): Promise<{ deleted: number; failed: number }> {
  let deleted = 0
  let failed = 0
  let localDeleted = false
  for (const [accountId, group] of groupByAccount(ids)) {
    // MailDesk 本地账户没有引擎：归档邮件只存在本地。
    // 非永久删除先进本地「已删除」（回收站，可复原），永久删除才真正删库 + 清附件缓存。
    if (accountId === LOCAL_ACCOUNT_ID) {
      const trash = permanent ? null : listFolders(LOCAL_ACCOUNT_ID).find((item) => item.role === "trash")
      if (trash) {
        const locators = messageLocators(group)
        const already = locators.filter((item) => item.folderId === trash.id).map((item) => item.id)
        const rest = locators.filter((item) => item.folderId !== trash.id).map((item) => item.id)
        if (rest.length > 0) {
          const moved = await moveMessages(rest, trash.id)
          deleted += moved.moved
          failed += moved.failed
        }
        if (already.length > 0) {
          dropMessageCaches(already)
          deleteMessageRows(already)
          deleted += already.length
          localDeleted = true
        }
        continue
      }
      dropMessageCaches(group)
      deleteMessageRows(group)
      deleted += group.length
      localDeleted = true
      continue
    }
    const engine = getEngine(accountId)
    if (!engine) {
      failed += group.length
      continue
    }
    try {
      const result = await engine.deleteMessages(group, permanent)
      deleted += result.deleted
      failed += result.failed
    } catch (error) {
      logger.error("[sync] delete failed", accountId, String(error))
      failed += group.length
    }
  }
  // 本地邮件删除/清空不会走引擎 afterLocalChange，附件页需要显式刷新事件
  if (localDeleted) emitSync({ type: "messages", accountId: LOCAL_ACCOUNT_ID, folderId: "", added: 0 })
  return { deleted, failed }
}

/** 正文懒加载入口：找不到引擎就当作没有正文，UI 显示占位。 */
export async function loadMessageBody(messageId: string): Promise<boolean> {
  try {
    const accountId = accountIdOfMessage(messageId)
    if (!accountId) return false
    const engine = getEngine(accountId)
    if (!engine) return false
    return await engine.fetchBody(messageId)
  } catch (error) {
    logger.error("[sync] load body failed", messageId, String(error))
    return false
  }
}
