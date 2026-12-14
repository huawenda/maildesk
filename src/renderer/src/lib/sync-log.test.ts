import { beforeEach, describe, expect, it } from "vitest"
import type { SyncEvent, SyncStatus } from "@shared/types"
import { clearSyncLog, getSyncLog, pushSyncLog } from "./sync-log"
import { syncEventAccountId } from "./sync-events"

const stateEvent = (status: Partial<SyncStatus> & { accountId: string }): SyncEvent => ({
  type: "state",
  status: { state: "selecting", ...status }
})

beforeEach(() => {
  clearSyncLog()
})

describe("pushSyncLog 合并", () => {
  it("连续「正在打开文件夹」只保留最新一条", () => {
    pushSyncLog(stateEvent({ accountId: "a", folder: "INBOX" }))
    pushSyncLog(stateEvent({ accountId: "a", folder: "Sent" }))
    pushSyncLog(stateEvent({ accountId: "a", folder: "Archive" }))
    const entries = getSyncLog()
    expect(entries).toHaveLength(1)
    expect(entries[0].event.type === "state" && entries[0].event.status.folder).toBe("Archive")
  })

  it("不同账户的「正在打开文件夹」不互相合并", () => {
    pushSyncLog(stateEvent({ accountId: "a", folder: "INBOX" }))
    pushSyncLog(stateEvent({ accountId: "b", folder: "INBOX" }))
    expect(getSyncLog()).toHaveLength(2)
  })

  it("同账户的进度只保留最新值，不同账户各留一条", () => {
    pushSyncLog({ type: "progress", accountId: "a", folder: "INBOX", fetched: 50, total: 200 })
    pushSyncLog({ type: "progress", accountId: "a", folder: "INBOX", fetched: 100, total: 200 })
    pushSyncLog({ type: "progress", accountId: "b", folder: "INBOX", fetched: 10, total: 20 })
    const entries = getSyncLog()
    expect(entries).toHaveLength(2)
    const first = entries[0].event
    expect(first.type === "progress" && first.fetched).toBe(100)
  })

  it("0 封的起始进度不进时间线", () => {
    pushSyncLog({ type: "progress", accountId: "a", folder: "INBOX", fetched: 0, total: 200 })
    expect(getSyncLog()).toHaveLength(0)
  })

  it("文件夹增删事件单独留痕", () => {
    pushSyncLog({ type: "folders", accountId: "a", added: 3, removed: 0 })
    expect(getSyncLog()).toHaveLength(1)
  })
})

describe("syncEventAccountId", () => {
  it("state 事件从 status 里取账户，其它事件从顶层取", () => {
    expect(syncEventAccountId(stateEvent({ accountId: "a" }))).toBe("a")
    expect(
      syncEventAccountId({ type: "messages", accountId: "b", folderId: "f", added: 1 })
    ).toBe("b")
  })
})
