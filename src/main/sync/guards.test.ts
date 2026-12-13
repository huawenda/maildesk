import { describe, expect, it } from "vitest"
import { MASS_ABSENCE_MIN, guardDeletion } from "./guards"

const base = {
  known: 100,
  missing: 10,
  serverCount: 90,
  observedComplete: true
}

describe("guardDeletion", () => {
  it("正常差异放行", () => {
    expect(guardDeletion(base)).toEqual({ allowed: true })
  })

  it("扫描不完整一律拒绝", () => {
    expect(guardDeletion({ ...base, observedComplete: false })).toEqual({
      allowed: false,
      reason: "incomplete"
    })
  })

  it("服务器返回空列表：拒绝（≥ 20 封时）", () => {
    expect(guardDeletion({ ...base, serverCount: 0, missing: 100 })).toEqual({
      allowed: false,
      reason: "empty"
    })
    expect(guardDeletion({ ...base, known: 19, missing: 19, serverCount: 0 })).toEqual({
      allowed: true
    })
  })

  it("缺失超过一半：拒绝；正好一半放行", () => {
    expect(guardDeletion({ ...base, known: 100, missing: 51, serverCount: 49 })).toEqual({
      allowed: false,
      reason: "mass"
    })
    expect(guardDeletion({ ...base, known: 100, missing: 50, serverCount: 50 })).toEqual({
      allowed: true
    })
  })

  it("小文件夹不做缺失过半判断", () => {
    expect(
      guardDeletion({ ...base, known: MASS_ABSENCE_MIN - 1, missing: MASS_ABSENCE_MIN - 1, serverCount: 0 })
    ).toEqual({ allowed: true })
  })
})
