import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { all, closeDb, get, openDb, run } from "./index"
import { initFirstSync, getFirstSync } from "./first-sync"
import { resetAccountFirstSyncData } from "./dev-reset"

const dir = mkdtempSync(join(tmpdir(), "maildesk-dev-reset-"))
const ACCOUNT = "acc-dev"
const FOLDER = "folder-dev"
const OTHER = "acc-other"

beforeAll(() => {
  openDb(dir)
  for (const id of [ACCOUNT, OTHER]) {
    run(
      "INSERT INTO account (id, email, imap_host, imap_port, security, username, created_at, sync_days) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      id,
      `${id}@example.com`,
      "imap.example.com",
      993,
      "tls",
      `${id}@example.com`,
      Date.now(),
      90
    )
  }
  run(
    "INSERT INTO folder (id, account_id, path, name, uid_validity, uid_next, last_synced_uid, backfill_uid, total_count, unread_count, enabled) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    FOLDER,
    ACCOUNT,
    "INBOX",
    "收件箱",
    123,
    42,
    41,
    15,
    2,
    1,
    1
  )
  run(
    "INSERT INTO folder (id, account_id, path, name) VALUES (?, ?, ?, ?)",
    "folder-other",
    OTHER,
    "INBOX",
    "收件箱"
  )
  run(
    "INSERT INTO message (id, folder_id, uid, subject) VALUES (?, ?, ?, ?), (?, ?, ?, ?)",
    "m1",
    FOLDER,
    1,
    "a",
    "m2",
    FOLDER,
    2,
    "b"
  )
  run(
    "INSERT INTO attachment (id, message_id, filename) VALUES (?, ?, ?)",
    "att1",
    "m1",
    "a.pdf"
  )
  initFirstSync(ACCOUNT, 90)
  run("UPDATE first_sync SET phase = 'ready', folders_total = 3, folders_done = 3 WHERE account_id = ?", ACCOUNT)
  run(
    "INSERT INTO sync_pass (account_id, folder_id, kind, mode, started_at) VALUES (?, ?, 'bootstrap', 'full', 1)",
    ACCOUNT,
    FOLDER
  )
  run(
    "INSERT INTO pending_flag (account_id, folder_id, uid, seen, created_at) VALUES (?, ?, 1, 1, 1)",
    ACCOUNT,
    FOLDER
  )
  run("INSERT INTO setting (key, value) VALUES (?, ?)", `attachmentPrefetch:${ACCOUNT}`, "[]")
  run("INSERT INTO setting (key, value) VALUES (?, ?)", `archive:${ACCOUNT}`, '{"enabled":true}')
})

afterAll(() => {
  closeDb()
  rmSync(dir, { recursive: true, force: true })
})

describe("resetAccountFirstSyncData", () => {
  it("保留账户/凭据语义与归档规则，清空邮件缓存引用、同步事实与队列并重置 first_sync", async () => {
    const batches: string[][] = []
    const result = await resetAccountFirstSyncData(ACCOUNT, 90, (ids) => batches.push(ids))
    expect(result.removedMessages).toBe(2)
    expect(batches.flat().sort()).toEqual(["m1", "m2"])

    // 账户、其他账户数据保留
    expect(get("SELECT id FROM account WHERE id = ?", ACCOUNT)).toBeTruthy()
    expect(all("SELECT id FROM message WHERE folder_id = ?", "folder-other")).toHaveLength(0)
    expect(get("SELECT name FROM folder WHERE id = ?", FOLDER)).toBeTruthy()
    expect(get("SELECT enabled FROM folder WHERE id = ?", FOLDER)).toMatchObject({ enabled: 1 })

    // 本账户邮件与附件级联清空
    expect(all("SELECT id FROM message WHERE folder_id = ?", FOLDER)).toHaveLength(0)
    expect(all("SELECT id FROM attachment")).toHaveLength(0)

    // 同步游标 / 对账事实归零，启用状态保留
    const folder = get<{
      uid_validity: number | null
      last_synced_uid: number
      backfill_uid: number | null
      total_count: number
      highest_modseq: string | null
      last_error: string | null
    }>("SELECT uid_validity, last_synced_uid, backfill_uid, total_count, highest_modseq, last_error FROM folder WHERE id = ?", FOLDER)
    expect(folder).toMatchObject({
      uid_validity: null,
      last_synced_uid: 0,
      backfill_uid: null,
      total_count: 0,
      highest_modseq: null,
      last_error: null
    })

    // 队列/扫描记录清理；归档规则（archive:<id>）保留
    expect(all("SELECT * FROM sync_pass WHERE account_id = ?", ACCOUNT)).toHaveLength(0)
    expect(all("SELECT * FROM pending_flag WHERE account_id = ?", ACCOUNT)).toHaveLength(0)
    expect(get("SELECT * FROM setting WHERE key = ?", `attachmentPrefetch:${ACCOUNT}`)).toBeUndefined()
    expect(get("SELECT * FROM setting WHERE key = ?", `archive:${ACCOUNT}`)).toBeTruthy()

    // 首次同步回到 connecting，范围保留
    expect(getFirstSync(ACCOUNT)).toMatchObject({ phase: "connecting", scopeDays: 90, paused: false })
  })

  it("无邮件的账户也能重置首批字段而不报错", async () => {
    const result = await resetAccountFirstSyncData(OTHER, null)
    expect(result.removedMessages).toBe(0)
    expect(getFirstSync(OTHER)).toMatchObject({ phase: "connecting", scopeDays: null })
  })
})
