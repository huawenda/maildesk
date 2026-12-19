import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileExists, safeFilename, uniquePath, writeEmptyFile } from "./attachments-fs"

describe("attachments-fs", () => {
  it("safeFilename 替换 Windows 保留字符并保留中文", () => {
    expect(safeFilename('a/b\\c:d*e?f"g<h>i|j.pdf')).toBe("a_b_c_d_e_f_g_h_i_j.pdf")
    expect(safeFilename("  报告 2026.xlsx  ")).toBe("报告 2026.xlsx")
  })

  it("safeFilename 空名退回「附件」并截断过长文件名", () => {
    expect(safeFilename("")).toBe("附件")
    expect(safeFilename("   ")).toBe("附件")
    expect(safeFilename("a".repeat(300))).toBe("a".repeat(180))
  })

  let dir: string
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "maildesk-fs-"))
  })
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it("uniquePath 重名时追加 (1)(2)… 且不覆盖已有文件", async () => {
    const first = join(dir, "report.pdf")
    writeFileSync(first, "x")
    const second = await uniquePath(dir, "report.pdf")
    expect(second).toBe(join(dir, "report (1).pdf"))
    writeFileSync(second, "x")
    const third = await uniquePath(dir, "report.pdf")
    expect(third).toBe(join(dir, "report (2).pdf"))
  })

  it("uniquePath 处理无扩展名文件", async () => {
    writeFileSync(join(dir, "README"), "x")
    expect(await uniquePath(dir, "README")).toBe(join(dir, "README (1)"))
  })

  it("fileExists 只对真实文件返回 true", async () => {
    expect(await fileExists(join(dir, "report.pdf"))).toBe(true)
    expect(await fileExists(join(dir, "missing.bin"))).toBe(false)
  })

  it("writeEmptyFile 原子写入 0 字节文件并清理 .part", async () => {
    const target = join(dir, "empty", "空附件.bin")
    await writeEmptyFile(target)
    expect(statSync(target).isFile()).toBe(true)
    expect(statSync(target).size).toBe(0)
    expect(await fileExists(`${target}.part`)).toBe(false)
  })
})
