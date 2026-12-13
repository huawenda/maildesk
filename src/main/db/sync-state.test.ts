import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { all, closeDb, get, openDb, run } from "./index"
import { deleteMessageByUid, saveIncoming, updateFlagsByUid } from "./messages"
import {
  countPendingFlags,
  deletePendingFlag,
  deletePendingFlags,
  finishSyncPass,
  getFolderSyncFacts,
  loadFolderServerSnapshots,
  loadPendingFlags,
  pruneSyncPasses,
  recentSyncPasses,
  resetFolderSyncFacts,
  saveFolderServerSnapshot,
  startSyncPass,
  upsertPendingFlag
} from "./sync-state"

const dir = mkdtempSync(join(tmpdir(), "maildesk-sync-state-"))
const ACCOUNT = "acc-sync"
const FOLDER = "folder-inbox"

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

describe("pending_flag", () => {
  it("写入、覆盖与重启后重载", () => {
    upsertPendingFlag(ACCOUNT, FOLDER, 10, true)
    upsertPendingFlag(ACCOUNT, FOLDER, 11, false)
    // 同一封再次切换：以最后一次为准，不产生第二行
    upsertPendingFlag(ACCOUNT, FOLDER, 10, false)

    const rows = loadPendingFlags(ACCOUNT)
    expect(rows).toHaveLength(2)
    expect(rows.find((row) => row.uid === 10)?.seen).toBe(false)
    expect(rows.find((row) => row.uid === 11)?.seen).toBe(false)
    expect(countPendingFlags(ACCOUNT)).toBe(2)
  })

  it("单条与批量删除", () => {
    upsertPendingFlag(ACCOUNT, FOLDER, 20, true)
    upsertPendingFlag(ACCOUNT, FOLDER, 21, true)
    upsertPendingFlag(ACCOUNT, FOLDER, 22, true)

    deletePendingFlag(FOLDER, 20)
    deletePendingFlags(FOLDER, [21, 22])

    expect(loadPendingFlags(ACCOUNT).map((row) => row.uid).sort()).toEqual([10, 11])
  })
})

describe("folder 同步事实", () => {
  it("服务端快照可持久化并重载", () => {
    saveFolderServerSnapshot(FOLDER, "120:3:121")
    expect(loadFolderServerSnapshots(ACCOUNT).get(FOLDER)).toBe("120:3:121")

    saveFolderServerSnapshot(FOLDER, null)
    expect(loadFolderServerSnapshots(ACCOUNT).has(FOLDER)).toBe(false)
  })

  it("UIDVALIDITY 重置清掉 modseq/快照并递增 epoch", () => {
    run(
      "UPDATE folder SET highest_modseq = ?, server_snapshot = ? WHERE id = ?",
      "9007199254740993",
      "1:0:2",
      FOLDER
    )
    const before = getFolderSyncFacts(FOLDER)
    expect(before?.highestModseq).toBe("9007199254740993")
    expect(before?.syncEpoch).toBe(0)

    resetFolderSyncFacts(FOLDER)

    const after = getFolderSyncFacts(FOLDER)
    expect(after?.highestModseq).toBeNull()
    expect(after?.serverSnapshot).toBeNull()
    expect(after?.syncEpoch).toBe(1)
  })
})

describe("按 UID 对齐服务器事件", () => {
  const incoming = (uid: number) => ({
    uid,
    messageId: `mid-${uid}`,
    subject: `s${uid}`,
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

  it("flags 事件更新已读/星标；未知 UID 返回 false", () => {
    saveIncoming(FOLDER, [incoming(30), incoming(31)])

    expect(updateFlagsByUid(FOLDER, 30, true, true)).toBe(true)
    const row = get<{ is_read: number; is_flagged: number }>(
      "SELECT is_read, is_flagged FROM message WHERE folder_id = ? AND uid = 30",
      FOLDER
    )
    expect(row?.is_read).toBe(1)
    expect(row?.is_flagged).toBe(1)

    expect(updateFlagsByUid(FOLDER, 999, true, false)).toBe(false)
  })

  it("VANISHED 只删指定 UID，不动归档行", () => {
    saveIncoming(FOLDER, [incoming(40)])
    run("UPDATE message SET archived_at = ? WHERE folder_id = ? AND uid = 40", Date.now(), FOLDER)
    // 归档行在真实数据里会被改成负数合成 UID；这里直接造一个同 UID 的归档行验证保护
    expect(deleteMessageByUid(FOLDER, 40)).toBeNull()
    expect(
      get<{ c: number }>("SELECT COUNT(*) AS c FROM message WHERE folder_id = ? AND uid = 40", FOLDER)?.c
    ).toBe(1)

    saveIncoming(FOLDER, [incoming(41)])
    const deleted = deleteMessageByUid(FOLDER, 41)
    expect(deleted).not.toBeNull()
    expect(
      get<{ c: number }>("SELECT COUNT(*) AS c FROM message WHERE folder_id = ? AND uid = 41", FOLDER)?.c
    ).toBe(0)
  })
})

describe("sync_pass", () => {
  it("开始/结束与最近记录", () => {
    const id = startSyncPass({ accountId: ACCOUNT, folderId: FOLDER, kind: "delta", mode: "full" })
    finishSyncPass(id, { added: 2, fetched: 3 })

    const recent = recentSyncPasses(ACCOUNT)
    expect(recent[0]?.id).toBe(id)
    expect(recent[0]?.kind).toBe("delta")
    expect(recent[0]?.result).toBe(JSON.stringify({ added: 2, fetched: 3 }))
    expect(recent[0]?.finishedAt).not.toBeNull()
  })

  it("按账户保留最近 N 条", () => {
    for (let index = 0; index < 305; index += 1) {
      const id = startSyncPass({ accountId: ACCOUNT, folderId: FOLDER, kind: "delta", mode: "full" })
      finishSyncPass(id, { index })
    }
    pruneSyncPasses(300)
    const count = all<{ c: number }>("SELECT COUNT(*) AS c FROM sync_pass WHERE account_id = ?", ACCOUNT)[0]
    expect(Number(count?.c)).toBe(300)
  })
})
