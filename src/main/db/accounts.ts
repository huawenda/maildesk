import { randomUUID } from "node:crypto"
import { ipcError } from "@shared/errors"
import type { Account, AccountInput } from "@shared/types"
import { all, get, run } from "./index"
import { initFirstSync } from "./first-sync"
import { savePassword } from "../security/credentials"
import { syncArchiveFolderLabel } from "./folders"

interface AccountRow {
  id: string
  email: string
  display_name: string | null
  imap_host: string
  imap_port: number
  security: Account["security"]
  username: string
  accent: string | null
  created_at: number
  sync_days: number | null
}

const toAccount = (row: AccountRow): Account => ({
  id: row.id,
  email: row.email,
  displayName: row.display_name,
  imapHost: row.imap_host,
  imapPort: row.imap_port,
  security: row.security,
  username: row.username,
  accent: row.accent,
  createdAt: row.created_at,
  syncDays: row.sync_days ?? null
})

export function listAccounts(): Account[] {
  // kind='local' 是 MailDesk 本地账户（归档目标），不是 IMAP 账户：不出现在 ☰、设置与同步引擎里
  return all<AccountRow>("SELECT * FROM account WHERE kind = 'imap' ORDER BY created_at ASC").map(toAccount)
}

export function getAccount(id: string): Account | null {
  const row = get<AccountRow>("SELECT * FROM account WHERE id = ?", id)
  return row ? toAccount(row) : null
}

export async function createAccount(input: AccountInput): Promise<Account> {
  const id = randomUUID()
  run(
    `INSERT INTO account (id, email, display_name, imap_host, imap_port, security, username, accent, created_at, sync_days)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    input.email,
    input.displayName?.trim() || null,
    input.imapHost,
    input.imapPort,
    input.security,
    input.username,
    input.accent ?? null,
    Date.now(),
    input.syncDays ?? null
  )
  await savePassword(id, input.password)
  // 首轮同步从这个阶段开始；ready 后普通增量不再读它
  initFirstSync(id, input.syncDays ?? null)
  return getAccount(id) as Account
}

export async function updateAccount(id: string, patch: Partial<AccountInput>): Promise<Account> {
  const current = getAccount(id)
  if (!current) throw ipcError("not-found", "account")
  const next = {
    email: patch.email ?? current.email,
    displayName: patch.displayName !== undefined ? patch.displayName.trim() || null : current.displayName,
    imapHost: patch.imapHost ?? current.imapHost,
    imapPort: patch.imapPort ?? current.imapPort,
    security: patch.security ?? current.security,
    username: patch.username ?? current.username,
    accent: patch.accent !== undefined ? patch.accent || null : current.accent,
    syncDays: patch.syncDays !== undefined ? patch.syncDays ?? null : current.syncDays
  }
  run(
    `UPDATE account SET email = ?, display_name = ?, imap_host = ?, imap_port = ?, security = ?, username = ?, accent = ?, sync_days = ?
     WHERE id = ?`,
    next.email,
    next.displayName,
    next.imapHost,
    next.imapPort,
    next.security,
    next.username,
    next.accent,
    next.syncDays,
    id
  )
  if (patch.password) await savePassword(id, patch.password)
  if (next.email !== current.email) syncArchiveFolderLabel({ id, email: next.email })
  return getAccount(id) as Account
}

// 删除逻辑单独成文件：不 import electron，可在 vitest 里直接测
export { removeAccount } from "./account-remove"
