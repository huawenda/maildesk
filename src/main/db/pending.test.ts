import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { all, closeDb, openDb, run } from "./index"
import type { IncomingMessage } from "./messages"
import { saveIncoming } from "./messages"
import {
  bumpPendingMoves,
  countPendingMoves,
  countPendingMovesForAccount,
  deletePendingMove,
  pendingMoveForMessage,
  pendingMovesForSource,
  pendingMovesForTarget,
  upsertPendingMove
} from "./pending"

const dir = mkdtempSync(join(tmpdir(), "maildesk-pending-"))
const ACCOUNT = "acc-pending"
const INBOX = "folder-inbox"
const ARCHIVE = "folder-archive"
const MESSAGE = "message-pending"

const incoming = (): IncomingMessage => ({
  uid: 10,
  messageId: "rfc-pending@example.com",
  subject: "s",
  fromName: null,
  fromAddr: null,
  to: [],
  cc: [],
  sentAt: Date.now(),
  size: 100,
  isRead: false,
  isFlagged: false,
  hasHtml: false,
  hasAttachments: false,
  snippet: null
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
  for (const [id, path, role] of [
    [INBOX, "INBOX", "inbox"],
    [ARCHIVE, "Archive", null]
  ] as const) {
    run(
      "INSERT INTO folder (id, account_id, path, name, role, enabled) VALUES (?, ?, ?, ?, ?, 1)",
      id,
      ACCOUNT,
      path,
      path,
      role
    )
  }
  saveIncoming(INBOX, [{ ...incoming(), id: MESSAGE }])
})

afterAll(() => {
  closeDb()
  rmSync(dir, { recursive: true, force: true })
})

describe("pending_move", () => {
  it("写入后可按目标/源查询，并可按 message 去重覆盖", () => {
    upsertPendingMove({
      messageId: MESSAGE,
      fromFolderId: INBOX,
      toFolderId: ARCHIVE,
      rfcMessageId: "rfc-pending@example.com",
      oldUid: 10
    })
    expect(countPendingMoves()).toBe(1)
    expect(pendingMovesForTarget(ARCHIVE).map((row) => row.messageId)).toEqual([MESSAGE])
    expect(pendingMovesForSource(INBOX).map((row) => row.messageId)).toEqual([MESSAGE])
    expect(pendingMoveForMessage(MESSAGE)?.oldUid).toBe(10)

    // 重复写入同一封：更新而不是新增
    upsertPendingMove({
      messageId: MESSAGE,
      fromFolderId: INBOX,
      toFolderId: ARCHIVE,
      rfcMessageId: "rfc-pending@example.com",
      oldUid: 10
    })
    expect(countPendingMoves()).toBe(1)
  })

  it("attempts 递增与删除", () => {
    bumpPendingMoves(ARCHIVE)
    expect(pendingMoveForMessage(MESSAGE)?.attempts).toBe(1)
    deletePendingMove(MESSAGE)
    expect(countPendingMoves()).toBe(0)
  })

  it("删除邮件时外键级联清掉 pending", () => {
    upsertPendingMove({
      messageId: MESSAGE,
      fromFolderId: INBOX,
      toFolderId: ARCHIVE,
      rfcMessageId: "rfc-pending@example.com",
      oldUid: 10
    })
    run("DELETE FROM message WHERE id = ?", MESSAGE)
    expect(all("SELECT message_id FROM pending_move").length).toBe(0)
  })

  it("按账户统计跟着 message → folder 归属", () => {
    saveIncoming(INBOX, [{ ...incoming(), id: "message-account-count" }])
    upsertPendingMove({
      messageId: "message-account-count",
      fromFolderId: INBOX,
      toFolderId: ARCHIVE,
      rfcMessageId: "rfc-pending@example.com",
      oldUid: 10
    })
    expect(countPendingMovesForAccount(ACCOUNT)).toBe(1)
    expect(countPendingMovesForAccount("another-account")).toBe(0)
  })
})
