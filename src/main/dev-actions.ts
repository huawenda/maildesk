import { ipcError } from "@shared/errors"
import { getAccount } from "./db/accounts"
import { resetAccountFirstSyncData } from "./db/dev-reset"
import { dropMessageCaches } from "./attachments"
import { startAccountSync, stopAccountSyncAndWait } from "./sync/engine-registry"

/**
 * dev-only：重置某账户的首次同步（保留账户/凭据/文件夹勾选/归档规则）。
 * 仅由开发模式 IPC 调用；生产包不注册该通道。
 */
export async function devResetFirstSync(accountId: string): Promise<{ removedMessages: number }> {
  const account = getAccount(accountId)
  if (!account) throw ipcError("not-found", "账户不存在")
  await stopAccountSyncAndWait(accountId)
  const result = await resetAccountFirstSyncData(accountId, account.syncDays ?? null, (ids) =>
    dropMessageCaches(ids)
  )
  startAccountSync(accountId)
  return result
}
