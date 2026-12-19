import { describe, expect, it } from "vitest"
import { attachmentDisplayStatus, attachmentRowStatus } from "./attachment-status"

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

describe("attachmentRowStatus", () => {
  const base = { cachedAt: null, localPath: null, removable: true, prefetchState: null }

  it("进行中 / 排队与缓存状态映射到行状态", () => {
    expect(attachmentRowStatus(base, "queued")).toBe("queued")
    expect(attachmentRowStatus(base, "downloading")).toBe("downloading")
    expect(attachmentRowStatus({ ...base, cachedAt: 1 })).toBe("downloaded")
    expect(attachmentRowStatus({ ...base, localPath: "/tmp/a.pdf" })).toBe("downloaded")
  })

  it("未下载按唯一副本与预取队列状态区分 missing / lost / retrying / skipped", () => {
    expect(attachmentRowStatus(base)).toBe("missing")
    expect(attachmentRowStatus({ ...base, removable: false })).toBe("lost")
    expect(attachmentRowStatus({ ...base, prefetchState: "retrying" })).toBe("retrying")
    expect(attachmentRowStatus({ ...base, prefetchState: "skipped" })).toBe("skipped")
  })
})
