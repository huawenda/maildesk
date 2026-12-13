import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { all, closeDb, get, openDb, run } from "./index"
import type { IncomingMessage } from "./messages"
import { resetFolderAfterUidValidity, saveIncoming, saveIncomingWithCarry } from "./messages"
import { clearFolderCarry, pruneCarry } from "./carry"

const dir = mkdtempSync(join(tmpdir(), "maildesk-carry-"))
const ACCOUNT = "acc-carry"
const FOLDER = "folder-carry"
const OLD_ID = "old-message-id"
const ATTACHMENT_ID = "old-attachment-id"

const incoming = (patch: Partial<IncomingMessage> = {}): IncomingMessage => ({
  uid: 10,
  messageId: "rfc@example.com",
  subject: "测试",
  fromName: "A",
  fromAddr: "a@example.com",
  to: [],
  cc: [],
  sentAt: Date.now(),
  size: 1024,
  isRead: false,
  isFlagged: false,
  hasHtml: false,
  hasAttachments: true,
  snippet: "old snippet",
  ...patch
})

beforeAll(() => {
  openDb(dir)
  run(
    "INSERT INTO account (id, email, imap_host, imap_port, security, username, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ACCOUNT,
    "me@example.com",
    "imap.example.com",
    993,
    "tls",
    "me@example.com",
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
})

afterAll(() => {
  closeDb()
  rmSync(dir, { recursive: true, force: true })
})

describe("UIDVALIDITY carry", () => {
  it("重建后按 Message-ID 认领：id / 正文 / 已读 / 附件缓存都保留", () => {
    saveIncoming(FOLDER, [incoming({ id: OLD_ID, uid: 10, isRead: true, isFlagged: true })])
    run(
      "UPDATE message SET body_text = ?, body_html = ?, snippet = ? WHERE id = ?",
      "hello body",
      "<p>hello body</p>",
      "hello",
      OLD_ID
    )
    run(
      `INSERT INTO attachment (id, message_id, filename, mime, size, content_id, local_path, part, cached_at)
       VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
      ATTACHMENT_ID,
      OLD_ID,
      "a.pdf",
      "application/pdf",
      2048,
      "D:/saved/a.pdf",
      "2",
      1700000000000
    )

    resetFolderAfterUidValidity(FOLDER)

    expect(all("SELECT id FROM message WHERE folder_id = ?", FOLDER)).toHaveLength(0)
    expect(all("SELECT old_id FROM message_carry WHERE folder_id = ?", FOLDER)).toHaveLength(1)
    expect(all("SELECT id FROM attachment_carry WHERE old_message_id = ?", OLD_ID)).toHaveLength(1)

    // 新 UID 体系重新扫到同一封：不传 id，由 claimCarry 复用旧 id
    const added = saveIncomingWithCarry(FOLDER, [incoming({ uid: 11 })])
    expect(added).toBe(1)

    const row = get<{
      id: string
      uid: number
      body_text: string | null
      body_html: string | null
      is_read: number
      is_flagged: number
    }>("SELECT id, uid, body_text, body_html, is_read, is_flagged FROM message WHERE folder_id = ?", FOLDER)
    expect(row?.id).toBe(OLD_ID)
    expect(row?.uid).toBe(11)
    expect(row?.body_text).toBe("hello body")
    expect(row?.body_html).toBe("<p>hello body</p>")
    expect(row?.is_read).toBe(1)
    expect(row?.is_flagged).toBe(1)

    const attachment = get<{ id: string; message_id: string; local_path: string | null; cached_at: number | null }>(
      "SELECT id, message_id, local_path, cached_at FROM attachment WHERE message_id = ?",
      OLD_ID
    )
    expect(attachment?.id).toBe(ATTACHMENT_ID)
    expect(attachment?.local_path).toBe("D:/saved/a.pdf")
    expect(attachment?.cached_at).toBe(1700000000000)

    // 认领后 carry 清空
    expect(all("SELECT old_id FROM message_carry WHERE folder_id = ?", FOLDER)).toHaveLength(0)
  })

  it("没有 RFC Message-ID 的邮件不进入 carry", () => {
    run("DELETE FROM message WHERE folder_id = ?", FOLDER)
    run("DELETE FROM message_carry WHERE folder_id = ?", FOLDER)
    saveIncoming(FOLDER, [incoming({ uid: 20, messageId: null })])
    resetFolderAfterUidValidity(FOLDER)
    expect(all("SELECT old_id FROM message_carry WHERE folder_id = ?", FOLDER)).toHaveLength(0)
  })

  it("clearFolderCarry 与 pruneCarry 能清掉残留", () => {
    run("DELETE FROM message WHERE folder_id = ?", FOLDER)
    run("DELETE FROM message_carry WHERE folder_id = ?", FOLDER)
    saveIncoming(FOLDER, [incoming({ uid: 30, messageId: "rfc-30@example.com" })])
    resetFolderAfterUidValidity(FOLDER)
    expect(all("SELECT old_id FROM message_carry WHERE folder_id = ?", FOLDER).length).toBeGreaterThan(0)
    clearFolderCarry(FOLDER)
    expect(all("SELECT old_id FROM message_carry WHERE folder_id = ?", FOLDER)).toHaveLength(0)

    saveIncoming(FOLDER, [incoming({ uid: 31, messageId: "rfc-31@example.com" })])
    resetFolderAfterUidValidity(FOLDER)
    run("UPDATE message_carry SET created_at = ? WHERE folder_id = ?", 0, FOLDER)
    pruneCarry(30, Date.now())
    expect(all("SELECT old_id FROM message_carry WHERE folder_id = ?", FOLDER)).toHaveLength(0)
  })
})
