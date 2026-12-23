import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { all, closeDb, get, openDb, run } from "./index"
import { deleteMessageByUid, saveIncoming, updateFlagsByUid } from "./messages"
import {
  abandonIncompletePasses,
  clearFolderGuardError,
  clearFolderSyncError,
  countPendingFlags,
  deletePendingFlag,
  deletePendingFlags,
  deletePendingFlagsForFolder,
  finishSyncPass,
  folderSyncStates,
  getFolderSyncFacts,
  loadFolderServerSnapshots,
  loadPendingFlags,
  pruneSyncPasses,
  recentSyncPasses,
  recentSyncPassSummaries,
  resetFolderSyncFacts,
  saveFolderServerSnapshot,
  setFolderHighestModseq,
  setFolderLastError,
  setFolderScan,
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

  it("清空文件夹时整箱丢弃待推送已读", () => {
    expect(countPendingFlags(ACCOUNT)).toBe(2)
    deletePendingFlagsForFolder(FOLDER)
    expect(loadPendingFlags(ACCOUNT)).toHaveLength(0)
    expect(countPendingFlags(ACCOUNT)).toBe(0)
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
  }, 20_000)
})

describe("面板扫描摘要", () => {
  it("folderSyncStates 按账户返回模式、扫描时间、错误与 modseq", () => {
    setFolderScan(FOLDER, "qresync", 1700000000000)
    setFolderLastError(FOLDER, "guard:mass")
    setFolderHighestModseq(FOLDER, "9876543210")

    const state = folderSyncStates(ACCOUNT).get(FOLDER)
    expect(state).toMatchObject({
      mode: "qresync",
      lastScanAt: 1700000000000,
      lastError: "guard:mass",
      highestModseq: "9876543210"
    })
    // 前面用例做过 UIDVALIDITY 重置，epoch 至少是 1；这里只确认它被返回
    expect(state?.syncEpoch).toBeGreaterThanOrEqual(1)
  })

  it("未知的 last_scan_kind 不冒充同步模式", () => {
    run("UPDATE folder SET last_scan_kind = ? WHERE id = ?", "weird", FOLDER)
    expect(folderSyncStates(ACCOUNT).get(FOLDER)?.mode).toBeNull()
  })

  it("最近扫描摘要解析 result；对账轮与损坏 JSON 返回 null 明细", () => {
    const id = startSyncPass({ accountId: ACCOUNT, folderId: FOLDER, kind: "delta", mode: "qresync" })
    finishSyncPass(id, { mode: "qresync", added: 5, fetched: 6 })
    const summary = recentSyncPassSummaries(ACCOUNT)[0]
    expect(summary).toMatchObject({ id, mode: "qresync", added: 5, fetched: 6, error: null })
    expect(summary.durationMs).not.toBeNull()

    const reconcileId = startSyncPass({ accountId: ACCOUNT, folderId: FOLDER, kind: "reconcile", mode: "full" })
    finishSyncPass(reconcileId, { reason: "manual" })
    const reconcile = recentSyncPassSummaries(ACCOUNT)[0]
    expect(reconcile.added).toBeNull()
    expect(reconcile.fetched).toBeNull()

    run("UPDATE sync_pass SET result = ? WHERE id = ?", "{oops", reconcileId)
    expect(recentSyncPassSummaries(ACCOUNT)[0]?.added).toBeNull()
  })
})

describe("错误清理与中断恢复", () => {
  it("扫描成功只清普通错误，guard:* 留给下一次健康对账", () => {
    setFolderLastError(FOLDER, "timeout")
    clearFolderSyncError(FOLDER)
    expect(getFolderSyncFacts(FOLDER)).not.toBeNull()
    expect(all<{ last_error: string | null }>("SELECT last_error FROM folder WHERE id = ?", FOLDER)[0]?.last_error).toBeNull()

    setFolderLastError(FOLDER, "guard:mass")
    clearFolderSyncError(FOLDER)
    expect(all<{ last_error: string | null }>("SELECT last_error FROM folder WHERE id = ?", FOLDER)[0]?.last_error).toBe(
      "guard:mass"
    )

    // 健康对账只清守卫错误，不动普通错误
    clearFolderGuardError(FOLDER)
    expect(all<{ last_error: string | null }>("SELECT last_error FROM folder WHERE id = ?", FOLDER)[0]?.last_error).toBeNull()
    setFolderLastError(FOLDER, "timeout")
    clearFolderGuardError(FOLDER)
    expect(all<{ last_error: string | null }>("SELECT last_error FROM folder WHERE id = ?", FOLDER)[0]?.last_error).toBe(
      "timeout"
    )
    setFolderLastError(FOLDER, null)
  })

  it("重启时把悬挂的 pass 标成中断，耗时为 0", () => {
    const id = startSyncPass({ accountId: ACCOUNT, folderId: FOLDER, kind: "delta", mode: "qresync" })
    expect(abandonIncompletePasses(ACCOUNT)).toBe(1)

    const row = all<{ finished_at: number | null; started_at: number; error: string | null }>(
      "SELECT finished_at, started_at, error FROM sync_pass WHERE id = ?",
      id
    )[0]
    expect(row?.error).toBe("interrupted")
    expect(row?.finished_at).toBe(row?.started_at)
    // 已收尾的 pass 不受影响
    expect(abandonIncompletePasses(ACCOUNT)).toBe(0)
  })

  it("最近扫描优先保留非 noop，未知模式回退 null", () => {
    for (let index = 0; index < 40; index += 1) {
      finishSyncPass(startSyncPass({ accountId: ACCOUNT, folderId: FOLDER, kind: "delta", mode: "noop" }), {})
    }
    const resetId = startSyncPass({ accountId: ACCOUNT, folderId: FOLDER, kind: "bootstrap", mode: "reset" })
    finishSyncPass(resetId, { added: 1 })
    for (let index = 0; index < 40; index += 1) {
      finishSyncPass(startSyncPass({ accountId: ACCOUNT, folderId: FOLDER, kind: "delta", mode: "noop" }), {})
    }

    const summaries = recentSyncPassSummaries(ACCOUNT, 12)
    expect(summaries).toHaveLength(12)
    expect(summaries.some((pass) => pass.mode === "reset")).toBe(true)

    run("UPDATE sync_pass SET mode = ? WHERE id = ?", "weird", resetId)
    expect(recentSyncPassSummaries(ACCOUNT, 12).find((pass) => pass.id === resetId)?.mode).toBeNull()
  })
})
