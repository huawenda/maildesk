import { describe, expect, it } from "vitest"
import {
  pruneSelection,
  selectAll,
  selectOnly,
  selectRange,
  toggleSelection
} from "./attachment-selection"

describe("attachment selection", () => {
  it("普通点击清空其他选择并把点击行设为活动行", () => {
    expect(selectOnly("b")).toEqual({ ids: ["b"], anchor: "b" })
  })

  it("Ctrl+点击在集合中增减，活动行跟着最后点击走", () => {
    expect(toggleSelection([], "a")).toEqual({ ids: ["a"], anchor: "a" })
    expect(toggleSelection(["a"], "b")).toEqual({ ids: ["a", "b"], anchor: "b" })
    expect(toggleSelection(["a", "b"], "a")).toEqual({ ids: ["b"], anchor: "a" })
  })

  it("Shift+点击按当前顺序选中区间，反向拖动同样成立", () => {
    const order = ["a", "b", "c", "d"]
    expect(selectRange(order, "b", "d")).toEqual({ ids: ["b", "c", "d"], anchor: "d" })
    expect(selectRange(order, "c", "a")).toEqual({ ids: ["a", "b", "c"], anchor: "a" })
    // 活动行不存在或已被刷新掉时退化成单选点击行
    expect(selectRange(order, "missing", "c")).toEqual({ ids: ["c"], anchor: "c" })
    expect(selectRange(order, null, "c")).toEqual({ ids: ["c"], anchor: "c" })
  })

  it("全选当前已加载列表，空列表不留下活动行", () => {
    expect(selectAll(["a", "b"])).toEqual({ ids: ["a", "b"], anchor: "a" })
    expect(selectAll([])).toEqual({ ids: [], anchor: null })
  })

  it("pruneSelection 只剔除已不在列表里的 id，无变化时返回原数组", () => {
    const current = ["a", "b"]
    expect(pruneSelection(current, new Set(["a", "b"]))).toBe(current)
    expect(pruneSelection(current, new Set(["b", "c"]))).toEqual(["b"])
  })
})
