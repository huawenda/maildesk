import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { closeDb, get, openDb, run } from "./index"
import {
  clearAttachmentCached,
  clearAttachmentLocalPath,
  flaggedAttachmentRows,
  listAttachments,
  setAttachmentCached
} from "./attachments"
import { protectedMessageIds } from "./messages"
import { setMessageBody } from "./message-body"
import { loadPrefetchQueue, savePrefetchQueue } from "./attachment-prefetch"

const dir = mkdtempSync(join(tmpdir(), "maildesk-attachments-"))
const ACCOUNT = "acc-1"
const INBOX = "folder-inbox"
const HIDDEN = "folder-hidden"

function insertMessage(options: {
  id: string
  folderId: string
  uid: number
  subject: string | null
  fromName?: string | null
  fromAddr?: string | null
  sentAt: number
}): void {
  run(
    "INSERT INTO message (id, folder_id, uid, subject, from_name, from_addr, sent_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    options.id,
    options.folderId,
    options.uid,
    options.subject,
    options.fromName ?? null,
    options.fromAddr ?? null,
    options.sentAt
  )
}

function insertAttachment(options: {
  id: string
  messageId: string
  filename: string
  size: number
  cachedAt?: number | null
  localPath?: string | null
}): void {
  run(
    "INSERT INTO attachment (id, message_id, filename, mime, size, content_id, local_path, cached_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    options.id,
    options.messageId,
    options.filename,
    "application/octet-stream",
    options.size,
    null,
    options.localPath ?? null,
    options.cachedAt ?? null
  )
}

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
    "INSERT INTO folder (id, account_id, path, name, enabled) VALUES (?, ?, ?, ?, ?)",
    INBOX,
    ACCOUNT,
    "INBOX",
    "收件箱",
    1
  )
  run(
    "INSERT INTO folder (id, account_id, path, name, enabled) VALUES (?, ?, ?, ?, ?)",
    HIDDEN,
    ACCOUNT,
    "Hidden",
    "隐藏",
    0
  )

  insertMessage({
    id: "m-1",
    folderId: INBOX,
    uid: 1,
    subject: "50% 折扣报表",
    fromName: "张三",
    fromAddr: "a_b@example.com",
    sentAt: 1_700_000_000_000
  })
  insertMessage({
    id: "m-2",
    folderId: INBOX,
    uid: 2,
    subject: "普通附件",
    fromName: "李四",
    fromAddr: "lisi@example.com",
    sentAt: 1_700_000_100_000
  })
  insertMessage({
    id: "m-hidden",
    folderId: HIDDEN,
    uid: 1,
    subject: "隐藏箱的附件",
    sentAt: 1_700_000_200_000
  })

  insertAttachment({
    id: "a-1",
    messageId: "m-1",
    filename: "报价单 50%.pdf",
    size: 2048,
    cachedAt: 1_700_000_300_000
  })
  insertAttachment({ id: "a-2", messageId: "m-2", filename: "photo.jpg", size: 4096 })
  insertAttachment({ id: "a-3", messageId: "m-2", filename: "存档.zip", size: 8192, localPath: "D:/save/x.zip" })
  insertAttachment({ id: "a-hidden", messageId: "m-hidden", filename: "secret.pdf", size: 1024 })
})

afterAll(() => {
  closeDb()
  rmSync(dir, { recursive: true, force: true })
})

const list = (patch: Partial<Parameters<typeof listAttachments>[0]> = {}) =>
  listAttachments({ offset: 0, limit: 50, ...patch })

describe("listAttachments", () => {
  it("只返回启用文件夹的附件，并按时间倒序", () => {
    const page = list()
    expect(page.total).toBe(3)
    expect(page.items.map((item) => item.id)).toEqual(["a-2", "a-3", "a-1"])
  })

  it("按 folderId 过滤，只返回该文件夹的附件", () => {
    expect(list({ folderId: INBOX }).items.map((item) => item.id)).toEqual(["a-2", "a-3", "a-1"])
    expect(list({ folderId: "folder-missing" }).total).toBe(0)
  })

  it("已下载 = 有缓存标记或保存路径；未下载 = 两者都没有", () => {
    expect(list({ status: "downloaded" }).items.map((item) => item.id)).toEqual(["a-2", "a-3", "a-1"].filter((id) => id !== "a-2"))
    expect(list({ status: "missing" }).items.map((item) => item.id)).toEqual(["a-2"])
  })

  it("附件名里的 % 按字面量匹配，不当通配符", () => {
    expect(list({ q: "50%" }).items.map((item) => item.id)).toEqual(["a-1"])
    expect(list({ q: "%" }).items.map((item) => item.id)).toEqual(["a-1"])
  })

  it("主题与发件人也能命中", () => {
    expect(list({ q: "普通" }).items.map((item) => item.id)).toEqual(["a-2", "a-3"])
    expect(list({ q: "a_b" }).items.map((item) => item.id)).toEqual(["a-1"])
  })

  it("limit / offset 分页且保留 total", () => {
    const page = list({ limit: 2, offset: 1 })
    expect(page.total).toBe(3)
    expect(page.items.map((item) => item.id)).toEqual(["a-3", "a-1"])
  })

  it("id 集合过滤（「下载中」筛选）：命中、未命中、空集合不查库，可与状态筛选叠加", () => {
    const byIds = (ids: string[], patch: Partial<Parameters<typeof listAttachments>[0]> = {}) =>
      listAttachments({ offset: 0, limit: 50, ...patch }, ids)
    expect(byIds(["a-1", "a-3"]).items.map((item) => item.id)).toEqual(["a-3", "a-1"])
    expect(byIds(["a-1", "a-3"]).total).toBe(2)
    expect(byIds(["nope"]).items).toEqual([])
    expect(byIds(["nope"]).total).toBe(0)
    expect(byIds([]).items).toEqual([])
    expect(byIds([]).total).toBe(0)
    // a-1 有缓存标记、a-2 没有：与 downloaded 叠加后只剩 a-1
    expect(byIds(["a-1", "a-2"], { status: "downloaded" }).items.map((item) => item.id)).toEqual(["a-1"])
    // 隐藏文件夹里的附件即使 id 命中也不返回
    expect(byIds(["a-hidden"]).items).toEqual([])
  })

  it("缓存标记可写可清", () => {
    setAttachmentCached("a-2", 1_700_000_400_000)
    expect(list({ status: "downloaded" }).total).toBe(3)
    clearAttachmentCached(["a-2"])
    expect(list({ status: "missing" }).items.map((item) => item.id)).toEqual(["a-2"])
  })
})

describe("附件缓存保护与正文重写", () => {
  it("protectedMessageIds：归档邮件与本地文件夹的邮件都受保护", () => {
    run(
      "INSERT INTO folder (id, account_id, path, name, enabled, local) VALUES (?, ?, ?, ?, ?, ?)",
      "folder-local",
      ACCOUNT,
      "Local",
      "本地",
      1,
      1
    )
    insertMessage({ id: "m-archived", folderId: INBOX, uid: 9, subject: "归档", sentAt: 1_700_000_500_000 })
    run("UPDATE message SET archived_at = ? WHERE id = ?", 1_700_000_500_001, "m-archived")
    insertMessage({ id: "m-local", folderId: "folder-local", uid: -1, subject: "本地", sentAt: 1_700_000_500_002 })
    const protectedIds = protectedMessageIds(["m-1", "m-archived", "m-local"])
    expect([...protectedIds].sort()).toEqual(["m-archived", "m-local"])
  })

  it("setMessageBody 保留已匹配附件的 id / local_path / cached_at，附件清空时删除旧行", () => {
    insertMessage({ id: "m-body", folderId: INBOX, uid: 20, subject: "重取正文", sentAt: 1_700_000_600_000 })
    run(
      "INSERT INTO attachment (id, message_id, filename, mime, size, content_id, local_path, part, cached_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      "a-body",
      "m-body",
      "doc.pdf",
      "application/pdf",
      10,
      null,
      "C:/saved/doc.pdf",
      "1.2",
      1_700_000_600_001
    )
    setMessageBody("m-body", "新正文", null, false, [
      {
        id: "",
        messageId: "m-body",
        filename: "doc.pdf",
        mime: "application/pdf",
        size: 10,
        contentId: null,
        localPath: null,
        cachedAt: null,
        part: "1.2"
      }
    ])
    const row = get<{ id: string; local_path: string | null; cached_at: number | null }>(
      "SELECT id, local_path, cached_at FROM attachment WHERE message_id = ?",
      "m-body"
    )
    expect(row).toEqual({ id: "a-body", local_path: "C:/saved/doc.pdf", cached_at: 1_700_000_600_001 })

    setMessageBody("m-body", "没有附件了", null, false, [])
    expect(get("SELECT id FROM attachment WHERE message_id = ?", "m-body")).toBeUndefined()
  })

  it("flaggedAttachmentRows 按游标翻页，并可按其他筛选收窄", () => {
    insertAttachment({ id: "a-flag-1", messageId: "m-local", filename: "one.bin", size: 1, cachedAt: 1 })
    insertAttachment({ id: "a-flag-2", messageId: "m-local", filename: "two.bin", size: 2, localPath: "C:/tmp/two.bin" })
    const first = flaggedAttachmentRows({ folderId: "folder-local", offset: 0, limit: 10 }, "", 1)
    expect(first.map((row) => row.id)).toEqual(["a-flag-1"])
    const next = flaggedAttachmentRows({ folderId: "folder-local", offset: 0, limit: 10 }, first[0].id, 10)
    expect(next.map((row) => row.id)).toEqual(["a-flag-2"])
    clearAttachmentLocalPath(["a-flag-2"])
    expect(listAttachments({ folderId: "folder-local", offset: 0, limit: 10 }).items.find((i) => i.id === "a-flag-2")?.localPath).toBeNull()
    // 本地文件夹的行带 folderLocal 标记，渲染层据此加「MailDesk · 」前缀
    expect(
      listAttachments({ folderId: "folder-local", offset: 0, limit: 10 }).items.every((item) => item.folderLocal)
    ).toBe(true)
  })

  it("待预取队列按账户持久化：保存可恢复，清空后删除 setting 行", () => {
    expect(loadPrefetchQueue("acc-queue")).toEqual([])
    const entries = [
      { messageId: "m-q-1", addedAt: 100, attempts: 2, nextAttemptAt: 500, skipped: false },
      { messageId: "m-q-2", addedAt: 200, attempts: 1, nextAttemptAt: Number.MAX_SAFE_INTEGER, skipped: true }
    ]
    savePrefetchQueue("acc-queue", entries)
    expect(loadPrefetchQueue("acc-queue")).toEqual(entries)
    savePrefetchQueue("acc-queue", [])
    expect(loadPrefetchQueue("acc-queue")).toEqual([])
    expect(get("SELECT value FROM setting WHERE key = ?", "attachmentPrefetch:acc-queue")).toBeUndefined()
  })
})
