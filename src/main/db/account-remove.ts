import { ipcError } from "@shared/errors"
import { all, get, run, transaction } from "./index"
import { getSettings, setSettings } from "./settings"

/**
 * 删除账户（只删本机数据，不动服务器）。
 *
 * 1. 只允许删 IMAP 账户：`maildesk-local` 是本地归档目录，误删会连同归档邮件一起消失；
 * 2. 邮件分批删除：大账户一次级联删几十万行 + FTS 触发器会把主进程卡住，
 *    每批 800 封并让出事件循环，窗口保持可响应；
 * 3. 顺带清掉没有外键的残留：`sync_pass`、归档规则 `archive:<id>`、文件夹角标设置。
 */
export async function removeAccount(id: string): Promise<void> {
  const row = get<{ kind: string }>("SELECT kind FROM account WHERE id = ?", id)
  if (!row) return
  if (row.kind !== "imap") throw ipcError("bad-request", "只能删除 IMAP 账户")

  const folderIds = all<{ id: string }>("SELECT id FROM folder WHERE account_id = ?", id).map(
    (folder) => folder.id
  )

  // 附件元数据、正文、FTS 由 message 的级联/触发器清理；分批是为了不长时间占住主线程
  for (;;) {
    const batch = all<{ id: string }>(
      `SELECT m.id FROM message m JOIN folder f ON f.id = m.folder_id
       WHERE f.account_id = ? LIMIT 800`,
      id
    )
    if (batch.length === 0) break
    const placeholders = batch.map(() => "?").join(",")
    transaction(() => {
      run(`DELETE FROM message WHERE id IN (${placeholders})`, ...batch.map((item) => item.id))
    })
    await new Promise<void>((resolve) => setImmediate(resolve))
  }

  // folder 级联 pending_flag / message_carry / attachment_carry；account 级联 credential / first_sync
  run("DELETE FROM folder WHERE account_id = ?", id)
  // 该账户的本地归档文件夹保留（归档副本是本地唯一一份），只解除归属后变为普通本地文件夹
  run("UPDATE folder SET archive_account_id = NULL WHERE local = 1 AND archive_account_id = ?", id)
  run("DELETE FROM account WHERE id = ?", id)

  // 没有外键的残留：扫描记录、归档规则、按文件夹记的角标口径
  run("DELETE FROM sync_pass WHERE account_id = ?", id)
  run("DELETE FROM setting WHERE key = ?", `archive:${id}`)
  const settings = getSettings()
  const modes = { ...settings.folderCountModes }
  let modesChanged = false
  for (const folderId of folderIds) {
    if (folderId in modes) {
      delete modes[folderId]
      modesChanged = true
    }
  }
  if (modesChanged) setSettings({ folderCountModes: modes })
}
