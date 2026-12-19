import { describe, expect, it } from "vitest"
import { DEFAULT_COLS, clampCol, normalizeCols, sumCols } from "./attachment-columns"

describe("attachment-columns", () => {
  it("clampCol 钳制到列最小宽度，非法值回落默认", () => {
    expect(clampCol("size", 120)).toBe(120)
    expect(clampCol("size", 10)).toBe(56)
    expect(clampCol("status", "wide")).toBe(DEFAULT_COLS.status)
    expect(clampCol("time", Number.NaN)).toBe(DEFAULT_COLS.time)
  })

  it("normalizeCols 补齐缺失列并保留合法值", () => {
    expect(normalizeCols({ size: 100 })).toEqual({
      ...DEFAULT_COLS,
      size: 100
    })
    expect(normalizeCols(null)).toEqual(DEFAULT_COLS)
  })

  it("sumCols 只汇总可见列（七列固定顺序）", () => {
    expect(sumCols(DEFAULT_COLS)).toBe(80 + 130 + 86 + 200 + 130 + 110 + 130)
    expect(sumCols({ ...DEFAULT_COLS, sender: 90 })).toBe(sumCols(DEFAULT_COLS) - 40)
  })
})
