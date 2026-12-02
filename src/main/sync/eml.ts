import { randomBytes } from "node:crypto"
import type { Address } from "@shared/types"

/**
 * 把本地库里的邮件重新拼成一封 MIME 消息，供 IMAP APPEND 回服务器。
 *
 * 只做「移动回服务器」这一种用途：正文取已缓存的 HTML（没有就用纯文本），
 * 附件从本地缓存读成 base64。原始邮件里未保存的头（References / In-Reply-To 等）无法还原，
 * 拼出来的信在服务器上是一封新邮件（Message-ID 沿用原值，便于按线索认领）。
 */
export interface EmlAttachment {
  filename: string | null
  mime: string | null
  data: Buffer
}

export interface EmlInput {
  fromName: string | null
  fromAddr: string | null
  to: Address[]
  cc: Address[]
  subject: string | null
  sentAt: number | null
  messageId: string | null
  bodyHtml: string | null
  bodyText: string | null
  attachments: EmlAttachment[]
}

/** RFC 2047：只对非 ASCII / 含控制字符的文本做 Base64 编码，纯 ASCII 原样输出 */
export function encodeHeaderText(value: string): string {
  const clean = value.replace(/[\r\n]+/g, " ").trim()
  if (/^[\x20-\x7e]*$/.test(clean)) return clean
  return `=?UTF-8?B?${Buffer.from(clean, "utf8").toString("base64")}?=`
}

const formatAddress = (name: string, address: string): string => {
  const cleanName = name.replace(/[\r\n]+/g, " ").trim()
  if (!cleanName) return address
  const encoded = /^[\x20-\x7e]*$/.test(cleanName) ? cleanName : encodeHeaderText(cleanName)
  // 纯 ASCII 名字含逗号/尖括号等特殊字符时加引号，避免被解析成多个地址
  const display = /^[\x20-\x7e]*$/.test(cleanName) && /[",<>@;:]/.test(cleanName) ? `"${cleanName.replace(/"/g, '\\"')}"` : encoded
  return `${display} <${address}>`
}

const formatAddressList = (list: Address[]): string =>
  list
    .filter((item) => item.address)
    .map((item) => formatAddress(item.name ?? "", item.address))
    .join(", ")

/** 按 76 字符折行的 base64：SMTP / IMAP 对超长行敏感 */
const wrapBase64 = (buffer: Buffer): string =>
  buffer
    .toString("base64")
    .replace(/(.{76})/g, "$1\r\n")

const rfc2822Date = (at: number | null): string => {
  const date = at ? new Date(at) : new Date()
  return date.toUTCString().replace(/GMT$/, "+0000")
}

const sanitizeHeader = (value: string) => value.replace(/[\r\n]+/g, " ")

export function buildEml(input: EmlInput): Buffer {
  const boundary = `----MailDesk_${Date.now().toString(36)}_${randomBytes(6).toString("hex")}`
  const headers: string[] = []
  if (input.fromAddr) {
    headers.push(`From: ${formatAddress(input.fromName ?? "", input.fromAddr)}`)
  }
  if (input.to.length > 0) headers.push(`To: ${formatAddressList(input.to)}`)
  if (input.cc.length > 0) headers.push(`Cc: ${formatAddressList(input.cc)}`)
  headers.push(`Subject: ${encodeHeaderText(input.subject ?? "(无主题)")}`)
  headers.push(`Date: ${rfc2822Date(input.sentAt)}`)
  headers.push(`Message-ID: ${sanitizeHeader(input.messageId ?? `<${randomBytes(12).toString("hex")}@maildesk.local>`)}`)
  headers.push("MIME-Version: 1.0")

  const html = input.bodyHtml ?? null
  const text = input.bodyText ?? ""
  const bodyPart = html !== null
    ? [
        "Content-Type: text/html; charset=utf-8",
        "Content-Transfer-Encoding: base64",
        "",
        wrapBase64(Buffer.from(html, "utf8"))
      ]
    : [
        "Content-Type: text/plain; charset=utf-8",
        "Content-Transfer-Encoding: base64",
        "",
        wrapBase64(Buffer.from(text, "utf8"))
      ]

  const parts: string[] = ["--" + boundary, ...bodyPart]
  for (const attachment of input.attachments) {
    const filename = encodeHeaderText(attachment.filename ?? "附件")
    const mime = attachment.mime || "application/octet-stream"
    parts.push(
      "--" + boundary,
      `Content-Type: ${sanitizeHeader(mime)}; name="${filename}"`,
      `Content-Disposition: attachment; filename="${filename}"`,
      "Content-Transfer-Encoding: base64",
      "",
      wrapBase64(attachment.data)
    )
  }

  const head = headers.join("\r\n")
  if (input.attachments.length === 0) {
    return Buffer.from(`${head}\r\n\r\n${bodyPart.join("\r\n")}\r\n`, "utf8")
  }

  const body = `${parts.join("\r\n")}\r\n--${boundary}--\r\n`
  return Buffer.from(
    `${head}\r\nContent-Type: multipart/mixed; boundary="${boundary}"\r\n\r\n${body}`,
    "utf8"
  )
}
