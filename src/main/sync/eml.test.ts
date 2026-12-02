import { describe, expect, it } from "vitest"
import { buildEml, encodeHeaderText } from "./eml"

const address = (name: string, addr: string) => ({ name, address: addr })

describe("encodeHeaderText", () => {
  it("纯 ASCII 原样返回，中文按 RFC2047 Base64 编码", () => {
    expect(encodeHeaderText("Hello World")).toBe("Hello World")
    const encoded = encodeHeaderText("测试主题")
    expect(encoded).toMatch(/^=\?UTF-8\?B\?/)
    const base64 = encoded.slice("=?UTF-8?B?".length, -2)
    expect(Buffer.from(base64, "base64").toString("utf8")).toBe("测试主题")
  })

  it("去掉头里的换行，防注入", () => {
    expect(encodeHeaderText("a\r\nBcc: evil@example.com")).toBe("a Bcc: evil@example.com")
  })
})

describe("buildEml", () => {
  const base = {
    fromName: "张三",
    fromAddr: "zhangsan@example.com",
    to: [address("李四", "lisi@example.com")],
    cc: [],
    subject: "周报",
    sentAt: Date.UTC(2026, 0, 2, 3, 4, 5),
    messageId: "<abc@example.com>",
    bodyHtml: "<p>你好</p>",
    bodyText: "你好",
    attachments: []
  }

  it("没有附件时是 single part text/html", () => {
    const raw = buildEml(base).toString("utf8")
    expect(raw.startsWith("From: ")).toBe(true)
    expect(raw).toContain("Message-ID: <abc@example.com>")
    expect(raw).toContain("Content-Type: text/html; charset=utf-8")
    expect(raw).not.toContain("multipart/mixed")
    // HTML 正文 base64 后应能还原
    const body = raw.slice(raw.lastIndexOf("\r\n\r\n") + 4).replace(/\r\n/g, "").trim()
    expect(Buffer.from(body, "base64").toString("utf8")).toBe("<p>你好</p>")
  })

  it("有附件时是 multipart/mixed，并带 Content-Disposition", () => {
    const raw = buildEml({
      ...base,
      attachments: [{ filename: "报告.pdf", mime: "application/pdf", data: Buffer.from("PDFDATA") }]
    }).toString("utf8")
    expect(raw).toContain("Content-Type: multipart/mixed; boundary=")
    expect(raw).toContain("Content-Disposition: attachment; filename=")
    expect(raw).toContain(Buffer.from("PDFDATA").toString("base64"))
    expect(raw.trimEnd().endsWith("--")).toBe(true)
  })

  it("没有 HTML 时退回纯文本", () => {
    const raw = buildEml({ ...base, bodyHtml: null }).toString("utf8")
    expect(raw).toContain("Content-Type: text/plain; charset=utf-8")
  })
})
