import { describe, expect, it } from "vitest"
import { attachmentDisplayStatus } from "./attachment-status"

describe("attachmentDisplayStatus", () => {
  it("进行中优先于已缓存/已保存", () => {
    expect(attachmentDisplayStatus({ transferStatus: "prefetching", cached: true })).toBe("prefetching")
    expect(attachmentDisplayStatus({ transferStatus: "queued" })).toBe("queued")
    expect(attachmentDisplayStatus({ transferStatus: "downloading", saving: true })).toBe("downloading")
  })

  it("保存动作与持久状态按 保存中 > 已保存 > 已缓存", () => {
    expect(attachmentDisplayStatus({ saving: true, saved: true, cached: true })).toBe("saving")
    expect(attachmentDisplayStatus({ saved: true, cached: true })).toBe("saved")
    expect(attachmentDisplayStatus({ cached: true })).toBe("cached")
  })

  it("失败不覆盖已有缓存；取消回到未下载", () => {
    expect(attachmentDisplayStatus({ transferStatus: "error", cached: true })).toBe("cached")
    expect(attachmentDisplayStatus({ transferStatus: "error" })).toBe("error")
    expect(attachmentDisplayStatus({ transferStatus: "canceled" })).toBe("idle")
  })

  it("removed 忽略旧的 cached / saved，回到未下载", () => {
    expect(
      attachmentDisplayStatus({ transferStatus: "removed", cached: true, saved: true })
    ).toBe("idle")
  })
})
