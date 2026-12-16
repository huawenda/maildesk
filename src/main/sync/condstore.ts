/**
 * 连接能力判定与 CONDSTORE 标志补丁：只有 CONDSTORE、没有 QRESYNC 时显式拉 CHANGEDSINCE，
 * 补齐旧邮件上的已读/星标变化；删除仍交给对账的 UID 差集。
 */
import type { ImapFlow } from "imapflow"
import type { Folder } from "@shared/types"
import { updateFlagsByUid } from "../db/messages"

/** 当前连接实际可用的增量能力；QRESYNC 隐含 CONDSTORE。 */
export function serverCaps(client: ImapFlow): { qresync: boolean; condstore: boolean } {
  const qresync = client.enabled.has("QRESYNC") || client.capabilities.has("QRESYNC")
  return {
    qresync,
    condstore:
      qresync ||
      client.enabled.has("CONDSTORE") ||
      client.capabilities.has("CONDSTORE")
  }
}

export interface CondstoreOptions {
  client(): ImapFlow | null
  stopped(): boolean
  noteFlagChanges(folderId: string, count: number): void
}

export async function fetchChangedFlags(
  opts: CondstoreOptions,
  folder: Folder,
  changedSince: string
): Promise<number> {
  const client = opts.client()
  if (!client) return 0
  let changed = 0
  for await (const message of client.fetch(
    "1:*",
    { uid: true, flags: true },
    { changedSince: BigInt(changedSince) }
  )) {
    if (opts.stopped()) break
    const uid = Number(message.uid)
    if (!Number.isFinite(uid)) continue
    const updated = updateFlagsByUid(
      folder.id,
      uid,
      message.flags?.has("\\Seen") ?? false,
      message.flags?.has("\\Flagged") ?? false
    )
    if (updated) changed += 1
  }
  opts.noteFlagChanges(folder.id, changed)
  return changed
}
