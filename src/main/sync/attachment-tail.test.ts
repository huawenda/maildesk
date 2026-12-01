import { describe, expect, it } from "vitest"
import { shouldFinalizeCompletePayload } from "./attachment-tail"

describe("shouldFinalizeCompletePayload", () => {
  it("字节数达到或略低于大小、且安静 5s 以上才收尾", () => {
    expect(shouldFinalizeCompletePayload(1000, 1000, 5_001)).toBe(true)
    expect(shouldFinalizeCompletePayload(997, 1000, 5_001)).toBe(true)
    expect(shouldFinalizeCompletePayload(995, 1000, 5_001)).toBe(false)
    expect(shouldFinalizeCompletePayload(999, 1000, 4_999)).toBe(false)
  })

  it("已收字节超过估计大小、或大小未知时绝不收尾（避免截断）", () => {
    expect(shouldFinalizeCompletePayload(1001, 1000, 60_000)).toBe(false)
    expect(shouldFinalizeCompletePayload(1000, null, 60_000)).toBe(false)
    expect(shouldFinalizeCompletePayload(1000, 0, 60_000)).toBe(false)
  })
})
