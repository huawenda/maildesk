import { describe, expect, it } from "vitest"
import type { MockMessage } from "../../data/types"
import { groupMessages } from "./grouping"

const message = (id: string, sentAt: string): MockMessage => ({
  id,
  folderId: "inbox",
  from: "发件人",
  address: "a@example.com",
  subject: "主题",
  snippet: "摘要",
  time: "11:23",
  sentAt,
  size: "1 KB",
  unread: false,
  starred: false,
  attachments: []
})

describe("groupMessages", () => {
  const now = new Date("2026-12-04T12:00:00")

  it("标签覆盖今天 / 昨天 / 同年 / 跨年", () => {
    const groups = groupMessages(
      [
        message("a", "2026-12-04T08:00:00"),
        message("b", "2026-12-03T08:00:00"),
        message("c", "2026-11-27T08:00:00"),
        message("d", "2025-12-31T08:00:00")
      ],
      now
    )
    expect(groups.map((group) => group.label)).toEqual([
      "今天",
      "昨天",
      "11月27日",
      "2025年12月31日"
    ])
  })

  it("组内与组间按时间倒序", () => {
    const groups = groupMessages(
      [
        message("old", "2026-11-27T08:00:00"),
        message("new", "2026-12-04T08:00:00"),
        message("mid", "2026-12-04T09:00:00")
      ],
      now
    )
    expect(groups.map((group) => group.key)).toEqual(["2026-12-4", "2026-11-27"])
    expect(groups[0].messages.map((item) => item.id)).toEqual(["mid", "new"])
  })

  it("同一天合并为一个组", () => {
    const groups = groupMessages(
      [
        message("a", "2026-12-04T08:00:00"),
        message("b", "2026-12-04T18:00:00")
      ],
      now
    )
    expect(groups).toHaveLength(1)
    expect(groups[0].messages.map((item) => item.id)).toEqual(["b", "a"])
  })
})
