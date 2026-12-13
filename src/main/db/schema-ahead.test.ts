import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { afterAll, describe, expect, it } from "vitest"
import { closeDb, getDb, openDb } from "./index"
import { MIGRATIONS } from "./schema"

const dir = mkdtempSync(join(tmpdir(), "maildesk-schema-ahead-"))

afterAll(() => {
  closeDb()
  rmSync(dir, { recursive: true, force: true })
})

describe("user_version 领先于本分支", () => {
  it("按列/表存在性补上 v18，并把版本对齐到本分支", () => {
    // 模拟 Electron/Tauri 共库：Tauri 已经把版本推到 19，但 v18 的同步事实结构不存在。
    const raw = new DatabaseSync(join(dir, "maildesk.db"))
    raw.exec("PRAGMA journal_mode = WAL")
    for (const sql of MIGRATIONS.slice(0, 17)) raw.exec(sql)
    raw.exec("PRAGMA user_version = 19")
    raw.close()

    openDb(dir)

    const folderColumns = (getDb().prepare("PRAGMA table_info(folder)").all() as { name: string }[]).map(
      (row) => row.name
    )
    expect(folderColumns).toContain("highest_modseq")
    expect(folderColumns).toContain("server_snapshot")

    const tables = (
      getDb().prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]
    ).map((row) => row.name)
    expect(tables).toContain("pending_flag")
    expect(tables).toContain("sync_pass")

    const version = getDb().prepare("PRAGMA user_version").get() as { user_version: number }
    expect(Number(version.user_version)).toBe(MIGRATIONS.length)
  })

  it("重复打开保持幂等", () => {
    closeDb()
    expect(() => openDb(dir)).not.toThrow()
    closeDb()
    expect(() => openDb(dir)).not.toThrow()
  })
})
