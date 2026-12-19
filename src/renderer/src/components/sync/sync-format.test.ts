import { afterEach, describe, expect, it, vi } from "vitest"
import type { FolderSyncSnapshot } from "@shared/types"
import {
  ACTIVE_STATES,
  folderBackfillLabel,
  folderErrorLabel,
  folderErrorTitle,
  folderSnapshotLabel,
  folderStatusLabel,
  passErrorLabel,
  passKindLabel,
  stateDotClass,
  statePillClass,
  stateTileClass
} from "./sync-format"

function folder(patch: Partial<FolderSyncSnapshot> = {}): FolderSyncSnapshot {
  return {
    id: "folder-1",
    path: "INBOX",
    name: "Inbox",
    role: "inbox",
    enabled: true,
    localCount: 0,
    unreadCount: 0,
    serverCount: 0,
    lastSyncedUid: 0,
    uidNext: null,
    backfillUid: null,
    backfill: null,
    busy: null,
    lastSyncAt: null,
    syncMode: null,
    lastScanAt: null,
    lastError: null,
    highestModseq: null,
    syncEpoch: 0,
    ...patch
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe("sync-format 纯展示辅助", () => {
  it("folderSnapshotLabel：系统文件夹用角色中文名，自建文件夹取路径末段", () => {
    expect(folderSnapshotLabel(folder({ role: "inbox", path: "INBOX", name: "Inbox" }))).toBe("收件箱")
    expect(folderSnapshotLabel(folder({ role: null, path: "Archive/2026/项目资料", name: "ignored" }))).toBe(
      "项目资料"
    )
    expect(folderSnapshotLabel(folder({ role: null, path: "", name: "自定义" }))).toBe("自定义")
  })

  it("folderBackfillLabel：进行中显示计数，无历史 / 未开始 / 完成 / 待补区分", () => {
    expect(folderBackfillLabel(folder({ backfill: { done: 5, total: 10 } }))).toBe("5 / 10")
    expect(folderBackfillLabel(folder({ backfillUid: null, localCount: 0, serverCount: 0 }))).toBe("无历史")
    expect(folderBackfillLabel(folder({ backfillUid: null, localCount: 3, serverCount: 3 }))).toBe("未开始")
    expect(folderBackfillLabel(folder({ backfillUid: 0 }))).toBe("完成")
    expect(folderBackfillLabel(folder({ backfillUid: 42 }))).toBe("待补")
  })

  it("folderStatusLabel：下载中 / 补全中 / 相对时间 / 待同步 / 未启用", () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-12-19T10:00:00Z"))
    expect(folderStatusLabel(folder({ busy: "fetching" }))).toBe("下载中")
    expect(folderStatusLabel(folder({ busy: "backfilling" }))).toBe("补全中")
    expect(folderStatusLabel(folder({ lastSyncAt: Date.now() - 125_000 }))).toBe("2 分钟前")
    expect(folderStatusLabel(folder({ lastSyncAt: null, enabled: true }))).toBe("待同步")
    expect(folderStatusLabel(folder({ lastSyncAt: null, enabled: false }))).toBe("未启用")
  })

  it("错误与扫描轮次文案映射", () => {
    expect(folderErrorLabel("guard:empty")).toBe("已拦截删除")
    expect(folderErrorLabel("timeout")).toBe("同步异常")
    expect(folderErrorTitle("guard:empty")).toBe("已阻止一次批量删除（服务器返回空列表）")
    expect(folderErrorTitle("guard:mass")).toBe("已阻止一次批量删除（缺失过半）")
    expect(folderErrorTitle("guard:incomplete")).toBe("已阻止一次批量删除（扫描不完整）")
    expect(folderErrorTitle("timeout")).toBe("timeout")
    expect(passKindLabel("bootstrap")).toBe("首屏")
    expect(passKindLabel("unknown-kind")).toBe("unknown-kind")
    expect(passErrorLabel("interrupted")).toBe("进程中断")
    expect(passErrorLabel("other")).toBe("other")
  })

  it("状态色阶按状态分组且不依赖文字也能区分", () => {
    expect(ACTIVE_STATES).toEqual(["connecting", "selecting", "fetching"])
    expect(statePillClass("idling")).toContain("success")
    expect(statePillClass("error")).toContain("destructive")
    expect(statePillClass("fetching")).toContain("primary")
    expect(stateTileClass("disconnected")).toContain("muted-foreground")
    expect(stateDotClass("idling")).toContain("success")
  })
})
