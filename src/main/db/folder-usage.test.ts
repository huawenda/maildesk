import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { IncomingMessage } from "./messages"
import { closeDb, openDb, run } from "./index"
import { folderUsage, saveIncoming } from "./messages"

const dir = mkdtempSync(join(tmpdir(), "maildesk-usage-"))
const ACCOUNT = "acc-usage"
const OTHER = "acc-other"

const message = (uid: number, patch: Partial<IncomingMessage> = {}): IncomingMessage => ({
  uid,
  messageId: `mid-${uid}`,
  subject: null,
  fromName: null,
  fromAddr: null,
  to: [],
  cc: [],
  sentAt: 1_700_000_000_000 + uid,
  size: 1024,
  isRead: false,
  isFlagged: false,
  hasHtml: false,
  hasAttachments: false,
  snippet: "",
  ...patch
})

const insertFolder = (id: string, accountId: string, path: string) =>
  run("INSERT INTO folder (id, account_id, path, name) VALUES (?, ?, ?, ?)", id, accountId, path, path)

beforeAll(() => {
  openDb(dir)
  for (const [id, email] of [
    [ACCOUNT, "me@example.com"],
    [OTHER, "other@example.com"]
  ]) {
    run(
      "INSERT INTO account (id, email, imap_host, imap_port, security, username, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      id,
      email,
      "imap.example.com",
      993,
      "tls",
      email,
      Date.now()
    )
  }
  insertFolder("inbox", ACCOUNT, "INBOX")
  insertFolder("plain", ACCOUNT, "Plain")
  insertFolder("foreign", OTHER, "INBOX")

  saveIncoming("inbox", [message(1), message(2)])
  saveIncoming("plain", [message(3)])
  saveIncoming("foreign", [message(4)])

  // 1：有 HTML 取 HTML 字节（中文 3 字节/字），不把纯文本重复计入；附件尺寸另外叠加
  run("UPDATE message SET body_text = ?, body_html = ? WHERE folder_id = ? AND uid = 1", "一二三四五", "你好", "inbox")
  run(
    "INSERT INTO attachment (id, message_id, filename, size) SELECT 'att-0', id, 'b.bin', 200 FROM message WHERE folder_id = ? AND uid = 1",
    "inbox"
  )
  // 2：没缓存正文：本体按「整封 − 附件」估算，再加上附件就是整封大小
  run("UPDATE message SET size = 1000 WHERE folder_id = ? AND uid = 2", "inbox")
  run(
    "INSERT INTO attachment (id, message_id, filename, size) SELECT 'att-1', id, 'a.bin', 400 FROM message WHERE folder_id = ? AND uid = 2",
    "inbox"
  )
  // 3：只有纯文本，没有附件
  run("UPDATE message SET body_text = ? WHERE folder_id = ? AND uid = 3", "abc", "plain")
})

afterAll(() => {
  closeDb()
  rmSync(dir, { recursive: true, force: true })
})

describe("folderUsage", () => {
  it("按文件夹统计数量与「邮件本体 + 附件」体积", () => {
    const rows = folderUsage(ACCOUNT)
    const inbox = rows.find((row) => row.folderId === "inbox")
    const plain = rows.find((row) => row.folderId === "plain")
    // 1：HTML 6 字节 + 附件 200；2：本体 600（1000 − 400）+ 附件 400 = 整封 1000
    expect(inbox).toEqual({ folderId: "inbox", count: 2, bytes: 6 + 200 + 1000 })
    expect(plain).toEqual({ folderId: "plain", count: 1, bytes: 3 })
  })

  it("只统计指定账户", () => {
    expect(folderUsage(OTHER).map((row) => row.folderId)).toEqual(["foreign"])
  })
})
