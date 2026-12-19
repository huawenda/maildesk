import { describe, expect, it } from "vitest"
import {
  fillSelfContact,
  isPreviewableAttachment,
  parseContact,
  summarizeContacts
} from "./reader"

describe("reader 纯逻辑", () => {
  it("isPreviewableAttachment 只看 MIME / 扩展名，不看列表图标 type", () => {
    expect(isPreviewableAttachment({ mime: "image/png", name: "photo.bin" })).toBe(true)
    expect(isPreviewableAttachment({ mime: null, name: "scan.JPG" })).toBe(true)
    expect(isPreviewableAttachment({ mime: "application/octet-stream", name: "archive.zip" })).toBe(false)
  })

  it("parseContact 解析「姓名 <地址>」与裸地址", () => {
    expect(parseContact('"张三" <zhang@example.com>')).toEqual({
      name: "张三",
      address: "zhang@example.com",
      full: '"张三" <zhang@example.com>'
    })
    expect(parseContact("li@example.com")).toEqual({
      name: "",
      address: "li@example.com",
      full: "li@example.com"
    })
  })

  it("summarizeContacts 少于等于 3 人全列，人多时截断加总数", () => {
    const people = ["a", "b", "c", "d"].map((name) => parseContact(`${name} <${name}@e.com>`))
    expect(summarizeContacts([], "发给")).toBe("发给：无")
    expect(summarizeContacts(people.slice(0, 2), "发给")).toBe("发给 a、b")
    expect(summarizeContacts(people, "发给")).toBe("发给 a、b 等 4 人")
  })

  it("fillSelfContact 只在收件人是自己且姓名是占位时补账户显示名", () => {
    const self = parseContact("me@example.com")
    expect(fillSelfContact(self, "我的名字", "me@example.com")).toEqual({
      name: "我的名字",
      address: "me@example.com",
      full: "我的名字 <me@example.com>"
    })
    expect(fillSelfContact(parseContact("他人 <other@example.com>"), "我的名字", "me@example.com")).toEqual({
      name: "他人",
      address: "other@example.com",
      full: "他人 <other@example.com>"
    })
    expect(fillSelfContact(parseContact("真实姓名 <me@example.com>"), "我的名字", "me@example.com").name).toBe(
      "真实姓名"
    )
  })
})
