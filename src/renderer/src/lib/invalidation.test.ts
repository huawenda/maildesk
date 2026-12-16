import { describe, expect, it } from "vitest"
import type { SyncEvent } from "@shared/types"
import { invalidateFromEvent } from "./invalidation"

describe("invalidateFromEvent", () => {
  it("messages：总是刷新文件夹；只有新邮件或正文落地才失效对应文件夹列表", () => {
    expect(
      invalidateFromEvent({ type: "messages", accountId: "a", folderId: "inbox", added: 0 })
    ).toEqual({ folders: true })
    expect(
      invalidateFromEvent({ type: "messages", accountId: "a", folderId: "inbox", added: 2 })
    ).toEqual({ folders: true, folderIds: ["inbox"] })
    expect(
      invalidateFromEvent({
        type: "messages",
        accountId: "a",
        folderId: "archive-1",
        added: 0,
        bodiesDone: true
      })
    ).toEqual({ folders: true, folderIds: ["archive-1"] })
    expect(
      invalidateFromEvent({ type: "messages", accountId: "local", folderId: "", added: 1 })
    ).toEqual({ folders: true, allFolders: true })
  })

  it("reconcile：有变化才全量失效；零变化返回 null", () => {
    expect(
      invalidateFromEvent({ type: "reconcile", added: 0, removed: 0, moved: 0, flags: 0 })
    ).toBeNull()
    expect(
      invalidateFromEvent({ type: "reconcile", added: 0, removed: 1, moved: 0, flags: 0 })
    ).toEqual({ folders: true, unread: true, allFolders: true })
    expect(invalidateFromEvent({ type: "reconcile", added: 0, removed: 0, moved: 0, flags: 0, folders: 1 })).toEqual({
      folders: true,
      unread: true,
      allFolders: true
    })
  })

  it("folders：总是刷新文件夹；有删除才失效列表", () => {
    expect(invalidateFromEvent({ type: "folders", added: 1, removed: 0 })).toEqual({ folders: true })
    expect(invalidateFromEvent({ type: "folders", added: 0, removed: 1 })).toEqual({
      folders: true,
      allFolders: true
    })
  })

  it("archive：归档了邮件才失效列表与未读", () => {
    expect(
      invalidateFromEvent({ type: "archive", archived: 0, skipped: 3, failed: 0 })
    ).toBeNull()
    expect(
      invalidateFromEvent({ type: "archive", archived: 2, skipped: 0, failed: 0 })
    ).toEqual({ folders: true, unread: true, allFolders: true })
  })

  it("recipients：有修正才失效列表；其余事件返回 null", () => {
    expect(invalidateFromEvent({ type: "recipients", updated: 0 })).toBeNull()
    expect(invalidateFromEvent({ type: "recipients", updated: 4 })).toEqual({ allFolders: true })
    const state: SyncEvent = { type: "state", status: { state: "idling" } }
    expect(invalidateFromEvent(state)).toBeNull()
    expect(invalidateFromEvent({ type: "guard", folderId: "f", folder: "收件箱", reason: "empty", known: 0, missing: 0 })).toBeNull()
  })
})
