import type { MockMessage } from "../../data/types"

export interface MessageGroup {
  key: string
  label: string
  messages: MockMessage[]
}

const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate())

/** 按天分组，组内与组间都按 sentAt 倒序；今天 / 昨天 / 同年日期 / 跨年日期 四种标签。 */
export function groupMessages(messages: MockMessage[], now = new Date()): MessageGroup[] {
  const sorted = [...messages].sort((a, b) => Date.parse(b.sentAt) - Date.parse(a.sentAt))
  const today = startOfDay(now)
  const yesterday = new Date(today)
  yesterday.setDate(today.getDate() - 1)

  const groups = new Map<string, MessageGroup>()
  for (const message of sorted) {
    const date = startOfDay(new Date(message.sentAt))
    const key = `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`
    let label: string
    if (date.getTime() === today.getTime()) label = "今天"
    else if (date.getTime() === yesterday.getTime()) label = "昨天"
    else if (date.getFullYear() === today.getFullYear()) label = `${date.getMonth() + 1}月${date.getDate()}日`
    else label = `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`

    const existing = groups.get(key)
    if (existing) existing.messages.push(message)
    else groups.set(key, { key, label, messages: [message] })
  }
  return [...groups.values()]
}
