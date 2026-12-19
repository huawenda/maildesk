import type { Attachment } from "@/lib/message"

export type SaveState = "saving" | "saved" | "error"

const PREVIEWABLE_EXT = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "avif"])

/** 能内联预览的判断只看 MIME / 扩展名：不能拿列表图标类型（type）当准绳，
 * 否则 application/octet-stream 的压缩包会走到预览接口被服务器拒绝。 */
export function isPreviewableAttachment(attachment: Pick<Attachment, "mime" | "name">): boolean {
  if (attachment.mime?.startsWith("image/")) return true
  const ext = attachment.name.split(".").pop()?.toLowerCase() ?? ""
  return PREVIEWABLE_EXT.has(ext)
}

/** 收件人展示用的联系条目：库里的 to/cc 是「姓名 <地址>」字符串。 */
export interface Contact {
  name: string
  address: string
  full: string
}

export function parseContact(value: string): Contact {
  const match = value.match(/^\s*(.*?)\s*<([^>]+)>\s*$/)
  if (match) {
    return {
      name: match[1].replace(/^["']|["']$/g, "").trim(),
      address: match[2].trim(),
      full: value.trim()
    }
  }
  return { name: "", address: value.trim(), full: value.trim() }
}

export const contactLabel = (contact: Contact): string => contact.name || contact.address

/** 折叠态摘要：人少时全列，人多时只给前两位 + 总数，避免几十个地址把头部撑爆。 */
export function summarizeContacts(contacts: Contact[], verb: string): string {
  if (contacts.length === 0) return `${verb}：无`
  if (contacts.length <= 3) return `${verb} ${contacts.map(contactLabel).join("、")}`
  return `${verb} ${contacts.slice(0, 2).map(contactLabel).join("、")} 等 ${contacts.length} 人`
}

/**
 * 邮件头里收件人常常只有地址或只把地址本地部分当姓名写（QQ/腾讯云通知都是这样），
 * 自己是收件人时用账户显示名补上；只补「自己」这一条，别人的姓名保持原样，不猜。
 */
export function fillSelfContact(contact: Contact, ownName?: string, ownEmail?: string): Contact {
  if (!ownName || !ownEmail) return contact
  if (contact.address.trim().toLowerCase() !== ownEmail.trim().toLowerCase()) return contact
  const name = contact.name.trim().toLowerCase()
  const address = contact.address.trim().toLowerCase()
  const placeholder = !name || name === address || name === address.split("@")[0]
  if (!placeholder) return contact
  return { ...contact, name: ownName, full: `${ownName} <${contact.address}>` }
}
