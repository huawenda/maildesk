import { describe, expect, it } from "vitest"
import { DEFAULT_COLS, clampCol, normalizeCompactCols } from "./message-list-cols"

describe("message-list-cols", () => {
  it("clampCol 对非法值回落默认值，并钳制到最小宽度", () => {
    expect(clampCol("sender", 120)).toBe(120)
    expect(clampCol("sender", 10)).toBe(56)
    expect(clampCol("sender", "wide")).toBe(DEFAULT_COLS.sender)
    expect(clampCol("date", Number.NaN)).toBe(DEFAULT_COLS.date)
  })

  it("normalizeCompactCols 补齐 HMR 后缺失的列并保留合法列宽", () => {
    expect(normalizeCompactCols({ sender: 180, date: 80 })).toEqual({
      sender: 180,
      date: 80,
      size: DEFAULT_COLS.size,
      folder: DEFAULT_COLS.folder
    })
    expect(normalizeCompactCols(null)).toEqual(DEFAULT_COLS)
    expect(normalizeCompactCols({ sender: 10, folder: 999 })).toEqual({
      sender: 56,
      date: DEFAULT_COLS.date,
      size: DEFAULT_COLS.size,
      folder: 999
    })
  })
})
