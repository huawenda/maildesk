import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { IncomingMessage } from "./messages"
import { all, closeDb, openDb, run } from "./index"
import { folderUsage, saveIncoming } from "./messages"
import {
  messagesMissingBodyBytes,
  setMessageBody,
  setMessageBodyBytes
} from "./message-body"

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
  insertFolder("legacy", ACCOUNT, "Legacy")

  saveIncoming("inbox", [message(1), message(2)])
  saveIncoming("plain", [message(3)])
  saveIncoming("foreign", [message(4)])
  // 迁移 v24 之前落库的行：有正文但没有 body_bytes，由后台回填
  saveIncoming("legacy", [message(5)])
  run("UPDATE message SET body_text = ? WHERE folder_id = ? AND uid = 5", "legacy", "legacy")

  // 1：有 HTML 取 HTML 字节（中文 3 字节/字），不把纯文本重复计入；附件尺寸另外叠加
  run("UPDATE message SET body_text = ?, body_html = ?, body_bytes = 6 WHERE folder_id = ? AND uid = 1", "一二三四五", "你好", "inbox")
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
  run("UPDATE message SET body_text = ?, body_bytes = 3 WHERE folder_id = ? AND uid = 3", "abc", "plain")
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

  it("旧行没有 body_bytes 时先按整封估算，回填后改用实际字节", () => {
    const before = folderUsage(ACCOUNT).find((row) => row.folderId === "legacy")
    expect(before?.bytes).toBe(1024)
    const missing = messagesMissingBodyBytes(ACCOUNT, 10)
    const row = missing.find((item) => item.bytes === 6)
    expect(row).toBeDefined()
    setMessageBodyBytes(row!.id, row!.bytes)
    expect(folderUsage(ACCOUNT).find((item) => item.folderId === "legacy")?.bytes).toBe(6)
  })

  it("写正文时同步维护 body_bytes（HTML 优先）", () => {
    const id = all<{ id: string }>("SELECT id FROM message WHERE folder_id = 'plain'")[0].id
    setMessageBody(id, "abcdef", "<p>你好</p>", true)
    const bytes = all<{ body_bytes: number }>("SELECT body_bytes FROM message WHERE id = ?", id)[0].body_bytes
    expect(bytes).toBe(Buffer.byteLength("<p>你好</p>", "utf8"))
  })
})
