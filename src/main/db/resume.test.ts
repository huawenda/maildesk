import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { all, closeDb, get, openDb, run } from "./index"
import type { IncomingMessage } from "./messages"
import { resetFolderAfterUidValidity, saveIncoming, saveIncomingWithCarry } from "./messages"
import { updateFolderCursor } from "./folders"
import {
  getFolderSyncFacts,
  resetFolderSyncFacts,
  saveFolderServerSnapshot,
  setFolderHighestModseq
} from "./sync-state"
import { countPendingMoves, pendingMoveForMessage, upsertPendingMove } from "./pending"

/**
 * 故障注入：模拟同步在 SELECT / FETCH / 事务 / 落库后游标前断开进程，
 * 验证引擎依赖的落库契约——
 * - 只有 flush 成功（saveIncoming + updateFolderCursor）的批次算数；
 * - 重放同一批是幂等的（UPSERT），不会产生重复行；
 * - 事务中途失败整批回滚，游标与事实不前进；
 * - UIDVALIDITY carry 与 pending_move 能跨重启恢复。
 *
 * 这里不连 IMAP：断开点都由测试显式制造，IMAP 交互仍按 docs/testing.md 手测。
 */

const dir = mkdtempSync(join(tmpdir(), "maildesk-resume-"))
const ACCOUNT = "acc-resume"
const FOLDER_INTERRUPT = "folder-interrupt"
const FOLDER_ROLLBACK = "folder-rollback"
const FOLDER_CARRY = "folder-carry"
const FOLDER_PENDING = "folder-pending"

const incoming = (patch: Partial<IncomingMessage> = {}): IncomingMessage => ({
  uid: 1,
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
  hasAttachments: false,
  snippet: "snippet",
  ...patch
})

/** 模拟进程重启：关库后重新打开同一目录，读到的必须是已提交状态。 */
function restart(): void {
  closeDb()
  openDb(dir)
}

function countMessages(folderId: string): number {
  return Number(get<{ c: number }>("SELECT COUNT(*) AS c FROM message WHERE folder_id = ?", folderId)?.c ?? 0)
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
  for (const [id, path] of [
    [FOLDER_INTERRUPT, "INBOX"],
    [FOLDER_ROLLBACK, "Rollback"],
    [FOLDER_CARRY, "Carry"],
    [FOLDER_PENDING, "Pending"]
  ] as const) {
    run(
      "INSERT INTO folder (id, account_id, path, name, role, enabled) VALUES (?, ?, ?, ?, NULL, 1)",
      id,
      ACCOUNT,
      path,
      path
    )
  }
})

afterAll(() => {
  closeDb()
  rmSync(dir, { recursive: true, force: true })
})

describe("故障注入：断流与重启", () => {
  it("FETCH 中途断流：只保留已 flush 的批次，游标停在最后一批，重放不重复", () => {
    const first = [incoming({ uid: 1, messageId: "a@example.com" }), incoming({ uid: 2, messageId: "b@example.com" })]
    // 引擎的 flush 契约：先落库，再推进游标
    expect(saveIncoming(FOLDER_INTERRUPT, first)).toBe(2)
    updateFolderCursor(FOLDER_INTERRUPT, { uidValidity: 1, uidNext: 100, lastSyncedUid: 2 })
    // 第二批还在内存里就断流：库里没有它，highest_modseq 也不应推进
    restart()

    expect(countMessages(FOLDER_INTERRUPT)).toBe(2)
    const facts = getFolderSyncFacts(FOLDER_INTERRUPT)
    expect(facts?.lastSyncedUid).toBe(2)
    expect(facts?.uidValidity).toBe(1)
    expect(facts?.highestModseq).toBeNull()

    // 重连后从游标之后继续；即使对同一批重复保存，也只是 UPSERT
    expect(saveIncoming(FOLDER_INTERRUPT, first)).toBe(0)
    expect(countMessages(FOLDER_INTERRUPT)).toBe(2)
    expect(saveIncoming(FOLDER_INTERRUPT, [incoming({ uid: 3, messageId: "c@example.com" })])).toBe(1)
    expect(countMessages(FOLDER_INTERRUPT)).toBe(3)
  })

  it("落库成功但游标提交前崩溃：重启后重放幂等，不会出现重复行", () => {
    // 与上一例的区别：这次连游标都没写，重启后会被重新拉一遍
    expect(saveIncoming(FOLDER_ROLLBACK, [incoming({ uid: 10, messageId: "r10@example.com" })])).toBe(1)
    restart()

    const facts = getFolderSyncFacts(FOLDER_ROLLBACK)
    expect(facts?.lastSyncedUid).toBe(0)
    expect(countMessages(FOLDER_ROLLBACK)).toBe(1)

    // 重放同一 UID：不新增，内容按最新头部覆盖
    expect(
      saveIncoming(FOLDER_ROLLBACK, [incoming({ uid: 10, messageId: "r10@example.com", subject: "新主题" })])
    ).toBe(0)
    expect(countMessages(FOLDER_ROLLBACK)).toBe(1)
    expect(get<{ subject: string }>("SELECT subject FROM message WHERE folder_id = ? AND uid = 10", FOLDER_ROLLBACK)?.subject).toBe(
      "新主题"
    )
  })

  it("事务中途失败整批回滚：不留半截行，游标与事实不前进", () => {
    const duplicatedId = "same-primary-key"
    // 同一批里 id 冲突：第一条插入成功、第二条违反主键，整个事务必须回滚
    expect(() =>
      saveIncoming(FOLDER_ROLLBACK, [
        incoming({ id: duplicatedId, uid: 20, messageId: "r20@example.com" }),
        incoming({ id: duplicatedId, uid: 21, messageId: "r21@example.com" })
      ])
    ).toThrow()

    expect(all("SELECT id FROM message WHERE folder_id = ? AND uid IN (20, 21)", FOLDER_ROLLBACK)).toHaveLength(0)
    const facts = getFolderSyncFacts(FOLDER_ROLLBACK)
    // 上一例推进到 10；失败批不改变游标与 modseq
    expect(facts?.lastSyncedUid).toBe(0)

    // 修正后重试成功，说明失败事务没有污染连接
    expect(
      saveIncoming(FOLDER_ROLLBACK, [
        incoming({ id: "r20", uid: 20, messageId: "r20@example.com" }),
        incoming({ id: "r21", uid: 21, messageId: "r21@example.com" })
      ])
    ).toBe(2)
    expect(countMessages(FOLDER_ROLLBACK)).toBe(3)
  })
})

describe("故障注入：重建与移动的跨重启恢复", () => {
  it("UIDVALIDITY 重置后崩溃：carry 跨重启保留，重复重置幂等，重建不丢正文与附件", () => {
    const oldId = "carry-old-id"
    saveIncoming(FOLDER_CARRY, [incoming({ id: oldId, uid: 5, messageId: "carry@example.com", isRead: true })])
    run(
      "UPDATE message SET body_text = ?, body_html = ? WHERE id = ?",
      "保住的正文",
      "<p>保住的正文</p>",
      oldId
    )
    run(
      `INSERT INTO attachment (id, message_id, filename, mime, size, content_id, local_path, part, cached_at)
       VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
      "carry-attachment",
      oldId,
      "a.pdf",
      "application/pdf",
      2048,
      "D:/cache/a.pdf",
      "2",
      1700000000000
    )
    updateFolderCursor(FOLDER_CARRY, { uidValidity: 1, uidNext: 10, lastSyncedUid: 5 })
    setFolderHighestModseq(FOLDER_CARRY, "1234567890")
    saveFolderServerSnapshot(FOLDER_CARRY, "5:5:10")

    // 引擎先重置（搬 carry + 删非归档），随即崩溃，事实还没来得及清
    resetFolderAfterUidValidity(FOLDER_CARRY)
    restart()

    expect(countMessages(FOLDER_CARRY)).toBe(0)
    expect(all("SELECT old_id FROM message_carry WHERE folder_id = ?", FOLDER_CARRY)).toHaveLength(1)
    expect(getFolderSyncFacts(FOLDER_CARRY)?.highestModseq).toBe("1234567890")

    // 重启后仍然看到 UIDVALIDITY 不一致，会再重置一次：carry 不能被第二轮覆盖掉
    resetFolderAfterUidValidity(FOLDER_CARRY)
    resetFolderSyncFacts(FOLDER_CARRY)
    restart()
    expect(all("SELECT old_id FROM message_carry WHERE folder_id = ?", FOLDER_CARRY)).toHaveLength(1)

    const facts = getFolderSyncFacts(FOLDER_CARRY)
    expect(facts?.syncEpoch).toBe(1)
    expect(facts?.highestModseq).toBeNull()
    expect(facts?.serverSnapshot).toBeNull()

    // 新 UID 体系扫到同一封：复用旧 id，正文、已读、附件缓存都对得上
    expect(saveIncomingWithCarry(FOLDER_CARRY, [incoming({ uid: 6, messageId: "carry@example.com" })])).toBe(1)
    const row = get<{ id: string; body_text: string | null; is_read: number }>(
      "SELECT id, body_text, is_read FROM message WHERE folder_id = ?",
      FOLDER_CARRY
    )
    expect(row?.id).toBe(oldId)
    expect(row?.body_text).toBe("保住的正文")
    expect(row?.is_read).toBe(1)
    expect(
      get<{ id: string; local_path: string | null }>(
        "SELECT id, local_path FROM attachment WHERE message_id = ?",
        oldId
      )
    ).toMatchObject({ id: "carry-attachment", local_path: "D:/cache/a.pdf" })
    expect(all("SELECT old_id FROM message_carry WHERE folder_id = ?", FOLDER_CARRY)).toHaveLength(0)
  })

  it("pending_move 跨重启保留，本地行被删除时级联清理", () => {
    const messageId = "pending-message"
    saveIncoming(FOLDER_PENDING, [incoming({ id: messageId, uid: 7, messageId: "pending@example.com" })])
    upsertPendingMove({
      messageId,
      fromFolderId: FOLDER_INTERRUPT,
      toFolderId: FOLDER_PENDING,
      rfcMessageId: "pending@example.com",
      oldUid: 7
    })
    restart()

    expect(countPendingMoves()).toBe(1)
    expect(pendingMoveForMessage(messageId)?.toFolderId).toBe(FOLDER_PENDING)

    // 永久删除 pending 行：外键级联把等待认领的记录一起清掉，不会永远挂起
    run("DELETE FROM message WHERE id = ?", messageId)
    expect(countPendingMoves()).toBe(0)
  })
})
