import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { IncomingMessage } from "./messages"
import { closeDb, openDb, run } from "./index"
import {
  archiveCandidates,
  archiveIntoLocalFolder,
  archivePreview,
  duplicateMessage,
  folderUidIndex,
  resetFolderAfterUidValidity,
  saveIncoming
} from "./messages"
import { getArchiveRule, normalizeArchiveRule, saveArchiveRule } from "./archive"
import { ensureArchiveFolder } from "./folders"

const dir = mkdtempSync(join(tmpdir(), "maildesk-archive-"))
const ACCOUNT = "acc-archive"
const DAY = 24 * 60 * 60 * 1000

const message = (uid: number, sentAt: number, patch: Partial<IncomingMessage> = {}): IncomingMessage => ({
  uid,
  messageId: `mid-${uid}`,
  subject: null,
  fromName: null,
  fromAddr: null,
  to: [],
  cc: [],
  sentAt,
  size: 2048,
  isRead: true,
  isFlagged: false,
  hasHtml: false,
  hasAttachments: false,
  snippet: "",
  ...patch
})

const insertFolder = (id: string, path: string, role: string | null, enabled = 1) =>
  run(
    "INSERT INTO folder (id, account_id, path, name, role, enabled) VALUES (?, ?, ?, ?, ?, ?)",
    id,
    ACCOUNT,
    path,
    path,
    role,
    enabled
  )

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
  insertFolder("inbox", "INBOX", "inbox")
  insertFolder("custom", "Work", null)
  insertFolder("trash", "Trash", "trash")
  // 用户隐藏（不同步）的文件夹：里面的邮件不应被自动归档
  insertFolder("off", "Hidden", null, 0)

  const now = Date.now()
  const old = now - 200 * DAY
  saveIncoming("inbox", [
    message(1, old), // 命中
    message(2, now), // 太新
    message(3, old, { isRead: false }), // 未读
    message(4, old, { isFlagged: true }), // 星标
    message(5, old, { isRead: true }) // 待测：归档后不再命中
  ])
  saveIncoming("custom", [message(6, old)])
  saveIncoming("trash", [message(7, old)])
  saveIncoming("off", [message(8, old)])

  // 附件：message 5 有一个未缓存附件，用来验证预览的「待下载」
  run(
    "INSERT INTO attachment (id, message_id, filename, size, cached_at) SELECT 'att-1', id, 'a.pdf', 4096, NULL FROM message WHERE folder_id = 'inbox' AND uid = 5"
  )
})

afterAll(() => {
  closeDb()
  rmSync(dir, { recursive: true, force: true })
})

describe("archiveCandidates", () => {
  it("只挑已读、未星标、超过月数、非系统垃圾箱的邮件", () => {
    const ids = archiveCandidates(ACCOUNT, 6, "all", 100).map((item) => item.uid)
    expect(ids.sort()).toEqual([1, 5, 6])
  })

  it("scope=inbox 时不含自建文件夹", () => {
    const ids = archiveCandidates(ACCOUNT, 6, "inbox", 100).map((item) => item.uid)
    expect(ids.sort()).toEqual([1, 5])
  })

  it("未启用的文件夹不进入候选（即使符合年龄与已读条件）", () => {
    const ids = archiveCandidates(ACCOUNT, 6, "all", 100).map((item) => item.uid)
    expect(ids).not.toContain(8)
  })

  it("已归档的行不再作为候选，并搬进账户归档文件夹", () => {
    const row = archiveCandidates(ACCOUNT, 6, "all", 100).find((item) => item.uid === 5)
    const archiveFolder = ensureArchiveFolder({ id: ACCOUNT, email: "me@example.com" })
    archiveIntoLocalFolder(row!.id, archiveFolder.id, Date.now())
    const ids = archiveCandidates(ACCOUNT, 6, "all", 100).map((item) => item.uid)
    expect(ids.sort()).toEqual([1, 6])
    // 原文件夹不再有这条 UID；归档文件夹里是合成负数 UID
    expect(folderUidIndex("inbox").has(5)).toBe(false)
    const local = folderUidIndex(archiveFolder.id)
    expect(local.size).toBe(1)
    const archived = [...local.values()][0]
    expect(archived.uid).toBeLessThan(0)
    expect(archived.archivedAt).not.toBeNull()
  })

  it("limit 生效（最旧的优先）", () => {
    const ids = archiveCandidates(ACCOUNT, 6, "all", 1).map((item) => item.uid)
    expect(ids).toEqual([1])
  })
})

describe("archivePreview", () => {
  it("统计命中封数与待下载附件", () => {
    const preview = archivePreview(ACCOUNT, 6, "all")
    // message 5 已归档，只剩 1 与 6，没有附件行
    expect(preview.total).toBe(2)
    expect(preview.bytes).toBe(4096)
    expect(preview.pendingAttachments).toBe(0)
  })
})

describe("UIDVALIDITY 重置", () => {
  it("保留本地归档的行，只清普通行", () => {
    run("INSERT INTO folder (id, account_id, path, name, role, enabled) VALUES (?, ?, ?, ?, ?, 1)", "reset", ACCOUNT, "Reset", "Reset", null)
    saveIncoming("reset", [message(1, Date.now() - 400 * DAY), message(2, Date.now() - 400 * DAY)])
    const rows = archiveCandidates(ACCOUNT, 6, "all", 100).filter((item) => item.folderId === "reset")
    archiveIntoLocalFolder(rows[0].id, "reset", Date.now())
    resetFolderAfterUidValidity("reset")
    const index = folderUidIndex("reset")
    expect(index.size).toBe(1)
    const left = [...index.values()][0]
    expect(left.archivedAt).not.toBeNull()
    expect(left.uid).toBeLessThan(0)
  })
})

describe("duplicateMessage", () => {
  it("复制生成新行（新 id、目标文件夹、合成 UID）", () => {
    const source = archiveCandidates(ACCOUNT, 6, "all", 100)[0]
    const target = ensureArchiveFolder({ id: ACCOUNT, email: "me@example.com" })
    const duplicated = duplicateMessage(source.id, target.id, -500, Date.now())
    expect(duplicated.id).not.toBe(source.id)
    const index = folderUidIndex(target.id)
    expect(index.has(-500)).toBe(true)
  })
})

describe("archive rule", () => {
  it("默认关闭、6 个月、收件箱 + 自建文件夹", () => {
    const rule = getArchiveRule("acc-none")
    expect(rule.enabled).toBe(false)
    expect(rule.months).toBe(6)
    expect(rule.scope).toBe("all")
  })

  it("保存时保留 lastResult 并钳制非法值", () => {
    const saved = saveArchiveRule(ACCOUNT, {
      enabled: true,
      months: 999,
      scope: "inbox",
      batchSize: 1,
      lastResult: { at: 123, archived: 2, skipped: 0, failed: 0 }
    })
    expect(saved.months).toBe(120)
    expect(saved.batchSize).toBe(10)
    expect(saved.lastResult?.archived).toBe(2)
    expect(getArchiveRule(ACCOUNT).enabled).toBe(true)
  })

  it("normalize 拒绝未知 scope", () => {
    expect(normalizeArchiveRule({ scope: "trash" }).scope).toBe("all")
  })
})
