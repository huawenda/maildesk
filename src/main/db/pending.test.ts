import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { all, closeDb, openDb, run } from "./index"
import type { IncomingMessage } from "./messages"
import { moveMessageRow, saveIncoming, saveIncomingWithCarry, settlePendingMoves } from "./messages"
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

describe("pending_move 目标箱认领", () => {
  const reset = () => {
    run("DELETE FROM pending_move")
    run("DELETE FROM message")
  }

  const setupPending = (id: string, rfcMessageId: string) => {
    saveIncoming(INBOX, [{ ...incoming(), id, messageId: rfcMessageId }])
    run("UPDATE message SET body_text = ? WHERE id = ?", "本地正文", id)
    moveMessageRow(id, ARCHIVE, -1)
    upsertPendingMove({
      messageId: id,
      fromFolderId: INBOX,
      toFolderId: ARCHIVE,
      rfcMessageId,
      oldUid: 10
    })
  }

  it("增量先看到目标箱：插入前认领，复用原行且不产生重复", () => {
    reset()
    setupPending("pending-claim", "claim@example.com")

    const added = saveIncomingWithCarry(ARCHIVE, [
      { ...incoming(), uid: 100, messageId: "claim@example.com" }
    ])
    expect(added).toBe(0)

    const rows = all<{ id: string; uid: number; body_text: string | null }>(
      "SELECT id, uid, body_text FROM message WHERE folder_id = ?",
      ARCHIVE
    )
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ id: "pending-claim", uid: 100, body_text: "本地正文" })
    expect(countPendingMoves()).toBe(0)
  })

  it("回填前已有重复行：保留 pending 行（正文/缓存），删掉先前插入的那行", () => {
    reset()
    setupPending("pending-rich", "dup@example.com")
    // 模拟旧路径：增量已经按新邮件插入了一行
    saveIncoming(ARCHIVE, [{ ...incoming(), id: "duplicate-row", uid: 200, messageId: "dup@example.com" }])

    const added = saveIncomingWithCarry(ARCHIVE, [
      { ...incoming(), uid: 200, messageId: "dup@example.com" }
    ])
    expect(added).toBe(0)

    const rows = all<{ id: string; uid: number; body_text: string | null }>(
      "SELECT id, uid, body_text FROM message WHERE folder_id = ?",
      ARCHIVE
    )
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ id: "pending-rich", uid: 200, body_text: "本地正文" })
    expect(countPendingMoves()).toBe(0)
  })

  it("对账兜底：没有新条目到达时，settlePendingMoves 也能合并重复行", () => {
    reset()
    setupPending("pending-settle", "settle@example.com")
    saveIncoming(ARCHIVE, [{ ...incoming(), id: "duplicate-settle", uid: 300, messageId: "settle@example.com" }])

    expect(settlePendingMoves(ARCHIVE)).toBe(1)
    const rows = all<{ id: string; uid: number }>("SELECT id, uid FROM message WHERE folder_id = ?", ARCHIVE)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ id: "pending-settle", uid: 300 })
    expect(countPendingMoves()).toBe(0)
    // 没有重复可合并时不再动作
    expect(settlePendingMoves(ARCHIVE)).toBe(0)
  })
})
