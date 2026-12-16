import { afterAll, describe, expect, it } from "vitest"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { all, closeDb, get, openDb, run } from "./index"

const dir = mkdtempSync(join(tmpdir(), "maildesk-stmt-"))

afterAll(() => {
  closeDb()
  rmSync(dir, { recursive: true, force: true })
})

describe("预编译语句缓存", () => {
  it("重复执行同一 SQL 结果一致，超出上限清空后仍可继续查询", () => {
    openDb(dir)
    run("CREATE TABLE cache_probe (id INTEGER PRIMARY KEY, value TEXT NOT NULL)")
    run("INSERT INTO cache_probe (id, value) VALUES (?, ?)", 1, "a")
    run("INSERT INTO cache_probe (id, value) VALUES (?, ?)", 2, "b")
    expect(get<{ value: string }>("SELECT value FROM cache_probe WHERE id = ?", 1)?.value).toBe("a")
    expect(get<{ value: string }>("SELECT value FROM cache_probe WHERE id = ?", 2)?.value).toBe("b")
    expect(all<{ id: number }>("SELECT id FROM cache_probe ORDER BY id").map((row) => row.id)).toEqual([1, 2])

    // 超过 256 条不同 SQL：触发清空，结果仍正确
    for (let index = 0; index < 300; index += 1) {
      expect(get<{ value: number }>(`SELECT ${index} AS value WHERE 1 = ?`, 1)?.value).toBe(index)
    }
    expect(all<{ id: number }>("SELECT id FROM cache_probe ORDER BY id").map((row) => row.id)).toEqual([1, 2])
    closeDb()
  })

  it("关闭后重新打开不会使用已失效的旧语句", () => {
    openDb(dir)
    expect(get<{ count: number }>("SELECT COUNT(*) AS count FROM cache_probe")?.count).toBe(2)
    closeDb()
    openDb(dir)
    expect(get<{ value: string }>("SELECT value FROM cache_probe WHERE id = ?", 2)?.value).toBe("b")
    closeDb()
  })
})
