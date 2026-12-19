import { describe, expect, it } from "vitest"
import { clampDevAttachmentsTotal, listDevAttachments } from "./dev-attachments"

const page = { offset: 0, limit: 50 } as const

describe("dev attachments mock", () => {
  it("总数钳制在合法区间且回退到默认值", () => {
    expect(clampDevAttachmentsTotal(237)).toBe(237)
    expect(clampDevAttachmentsTotal(0)).toBe(1)
    expect(clampDevAttachmentsTotal(99999)).toBe(5000)
    expect(clampDevAttachmentsTotal(Number.NaN)).toBe(237)
    expect(clampDevAttachmentsTotal("300")).toBe(237)
  })

  it("按每页 50 条切片：237 条拆成 5 页，末页 37 条且跨页顺序稳定", () => {
    const override = { total: 237 }
    const first = listDevAttachments(override, { ...page, sort: "time", direction: "desc" })
    expect(first.total).toBe(237)
    expect(first.items).toHaveLength(50)
    expect(first.items[0]?.id).toBe("dev-attachment-1")
    expect(first.items[0]?.filename).toBeTruthy()
    expect(first.items[0]?.cachedAt).toBeNull()

    const second = listDevAttachments(override, { ...page, offset: 50, sort: "time", direction: "desc" })
    expect(second.items[0]?.id).toBe("dev-attachment-51")

    const last = listDevAttachments(override, { ...page, offset: 200, sort: "time", direction: "desc" })
    expect(last.items).toHaveLength(37)
    expect(last.items.at(-1)?.id).toBe("dev-attachment-237")

    const allIds = new Set([...first.items, ...second.items].map((item) => item.id))
    expect(allIds.size).toBe(100)

    const beyond = listDevAttachments(override, { ...page, offset: 250, sort: "time", direction: "desc" })
    expect(beyond.items).toEqual([])
    expect(beyond.total).toBe(237)
  })

  it("筛选语义与真实查询一致：状态、文件夹、关键词", () => {
    const override = { total: 237 }
    expect(listDevAttachments(override, { ...page, status: "missing" }).total).toBe(237)
    expect(listDevAttachments(override, { ...page, status: "downloaded" }).total).toBe(0)
    expect(listDevAttachments(override, { ...page, status: "downloading" }).total).toBe(0)
    expect(listDevAttachments(override, { ...page, folderId: "real-folder" }).total).toBe(0)

    const byName = listDevAttachments(override, { ...page, q: "合同扫描件" })
    expect(byName.total).toBeGreaterThan(0)
    expect(byName.items.every((item) => item.filename?.includes("合同扫描件"))).toBe(true)

    const bySender = listDevAttachments(override, { ...page, q: "张三" })
    expect(bySender.total).toBeGreaterThan(0)
    expect(bySender.items.every((item) => item.fromName === "张三")).toBe(true)

    const noMatch = listDevAttachments(override, { ...page, q: "不存在的关键词" })
    expect(noMatch.total).toBe(0)
    expect(noMatch.items).toEqual([])
  })

  it("名称 / 大小 / 时间排序与方向生效", () => {
    const override = { total: 12 }
    const byNameAsc = listDevAttachments(override, { ...page, sort: "name", direction: "asc" })
    const names = byNameAsc.items.map((item) => item.filename ?? "")
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, "zh-CN")))

    const bySizeAsc = listDevAttachments(override, { ...page, sort: "size", direction: "asc" })
    const sizes = bySizeAsc.items.map((item) => item.size ?? 0)
    expect(sizes).toEqual([...sizes].sort((a, b) => a - b))

    const byTimeDesc = listDevAttachments(override, { ...page, sort: "time", direction: "desc" })
    const times = byTimeDesc.items.map((item) => item.sentAt ?? 0)
    expect(times).toEqual([...times].sort((a, b) => b - a))
  })
})
