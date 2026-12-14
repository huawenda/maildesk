import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { all, closeDb, get, openDb, run } from "./index"
import { removeAccount } from "./account-remove"
import type { IncomingMessage } from "./messages"
import { saveIncoming } from "./messages"
import { setSettings, getSettings } from "./settings"

const dir = mkdtempSync(join(tmpdir(), "maildesk-account-remove-"))
const ACCOUNT = "acc-remove"
const FOLDER = "folder-remove"

const incoming = (): IncomingMessage => ({
  uid: 1,
  messageId: "rfc-remove@example.com",
  subject: "会被删掉",
  fromName: "A",
  fromAddr: "a@example.com",
  to: [],
  cc: [],
  sentAt: Date.now(),
  size: 512,
  isRead: false,
  isFlagged: false,
  hasHtml: false,
  hasAttachments: false,
  snippet: "bye"
})

beforeAll(() => {
  openDb(dir)
  run(
    `INSERT INTO account (id, email, imap_host, imap_port, security, username, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ACCOUNT,
    "bye@example.com",
    "imap.example.com",
    993,
    "tls",
    "bye@example.com",
    Date.now()
  )
  run(
    "INSERT INTO folder (id, account_id, path, name, role, enabled) VALUES (?, ?, ?, ?, ?, 1)",
    FOLDER,
    ACCOUNT,
    "INBOX",
    "INBOX",
    "inbox"
  )
  saveIncoming(FOLDER, [incoming()])
  const messageId = all<{ id: string }>("SELECT id FROM message WHERE folder_id = ?", FOLDER)[0].id
  run(
    `INSERT INTO attachment (id, message_id, filename, mime, size, content_id, local_path)
     VALUES ('att-1', ?, 'a.pdf', 'application/pdf', 10, NULL, NULL)`,
    messageId
  )
  run(
    "INSERT INTO pending_flag (account_id, folder_id, uid, seen, created_at) VALUES (?, ?, 1, 1, 1)",
    ACCOUNT,
    FOLDER
  )
  run(
    "INSERT INTO sync_pass (account_id, folder_id, kind, mode, started_at) VALUES (?, ?, 'folder', 'full', 1)",
    ACCOUNT,
    FOLDER
  )
  run("INSERT INTO setting (key, value) VALUES (?, '{}')", `archive:${ACCOUNT}`)
  setSettings({ folderCountModes: { [FOLDER]: "total", "other-folder": "unread" } })
  expect(get<{ c: number }>("SELECT COUNT(*) AS c FROM message")?.c).toBeGreaterThan(0)
})

afterAll(() => {
  closeDb()
  rmSync(dir, { recursive: true, force: true })
})

describe("删除账户", () => {
  it("不允许删除 MailDesk 本地账户", async () => {
    await expect(removeAccount("maildesk-local")).rejects.toThrow(/IMAP/)
    expect(get<{ kind: string }>("SELECT kind FROM account WHERE id = 'maildesk-local'")?.kind).toBe(
      "local"
    )
  })

  it("级联清掉账户的全部本机数据，并清没有外键的残留", async () => {
    await removeAccount(ACCOUNT)
    expect(get("SELECT id FROM account WHERE id = ?", ACCOUNT)).toBeUndefined()
    expect(all("SELECT id FROM folder WHERE account_id = ?", ACCOUNT)).toHaveLength(0)
    expect(all("SELECT id FROM message WHERE folder_id = ?", FOLDER)).toHaveLength(0)
    expect(all("SELECT id FROM attachment")).toHaveLength(0)
    expect(all("SELECT * FROM pending_flag")).toHaveLength(0)
    expect(all("SELECT * FROM sync_pass")).toHaveLength(0)
    expect(get("SELECT * FROM setting WHERE key = ?", `archive:${ACCOUNT}`)).toBeUndefined()
    // 其他文件夹的角标口径保留
    expect(getSettings().folderCountModes).toEqual({ "other-folder": "unread" })
    // 本地账户不受影响
    expect(get<{ kind: string }>("SELECT kind FROM account WHERE id = 'maildesk-local'")?.kind).toBe(
      "local"
    )
    expect(all("SELECT id FROM message")).toHaveLength(0)
  })

  it("重复删除是幂等的", async () => {
    await expect(removeAccount(ACCOUNT)).resolves.toBeUndefined()
  })
})
