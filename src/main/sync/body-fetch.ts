/**
 * 点开邮件时按需补正文（PRD 7.6）：走与同步相同的 BODYSTRUCTURE + part 路径；
 * 正文已在库里但 HTML 仍残留 cid: 时，只补内嵌图，不重写附件表。
 */
import type { ImapFlow, MessageStructureObject } from "imapflow"
import { getFolder } from "../db/folders"
import { getMessageLocator, hasUnresolvedInlineImages } from "../db/message-body"

export interface BodyFetchOptions {
  client(): ImapFlow | null
  ensureConnected(): Promise<void>
  repairedInline: Set<string>
  repairInlineImages(
    uid: number,
    messageId: string,
    structure: MessageStructureObject,
    client: ImapFlow
  ): Promise<boolean>
  fetchBodies(
    folderId: string,
    items: { uid: number; structure?: MessageStructureObject }[],
    client?: ImapFlow | null
  ): Promise<void>
}

export async function fetchBodyNow(opts: BodyFetchOptions, messageId: string): Promise<boolean> {
  const locator = getMessageLocator(messageId)
  if (locator.hasBody) {
    if (opts.repairedInline.has(messageId) || !hasUnresolvedInlineImages(messageId)) return true
    const folder = getFolder(locator.folderId)
    if (!folder) return true
    await opts.ensureConnected()
    const client = opts.client()
    if (!client) return true
    const lock = await client.getMailboxLock(folder.path)
    try {
      const found = await client.fetchOne(String(locator.uid), { bodyStructure: true }, { uid: true })
      if (!found || !found.bodyStructure) return true
      const repaired = await opts.repairInlineImages(
        locator.uid,
        messageId,
        found.bodyStructure,
        client
      )
      // 只有真补上了才记住；网络失败下次打开还能再试
      if (repaired) opts.repairedInline.add(messageId)
    } finally {
      lock.release()
    }
    return true
  }
  const folder = getFolder(locator.folderId)
  if (!folder) return false
  await opts.ensureConnected()
  const client = opts.client()
  if (!client) return false
  const lock = await client.getMailboxLock(folder.path)
  try {
    const found = await client.fetchOne(String(locator.uid), { bodyStructure: true }, { uid: true })
    if (!found || !found.bodyStructure) return false
    await opts.fetchBodies(folder.id, [{ uid: locator.uid, structure: found.bodyStructure }], client)
    return getMessageLocator(messageId).hasBody
  } finally {
    lock.release()
  }
}
