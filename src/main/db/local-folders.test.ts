import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { closeDb, openDb } from "./index"
import {
  createLocalFolder,
  deleteLocalFolder,
  listLocalFolders,
  LOCAL_INBOX_ID,
  LOCAL_SENT_ID,
  LOCAL_TRASH_ID,
  renameLocalFolder
} from "./folders"
import { folderUidIndex, saveIncoming } from "./messages"

const dir = mkdtempSync(join(tmpdir(), "maildesk-local-folders-"))

beforeAll(() => {
  openDb(dir)
})

afterAll(() => {
  closeDb()
  rmSync(dir, { recursive: true, force: true })
})

describe("MailDesk 本地文件夹", () => {
  it("迁移后自带收件箱、已发送与已删除（回收站排最后）", () => {
    const folders = listLocalFolders()
    expect(folders.map((folder) => folder.id)).toEqual([LOCAL_INBOX_ID, LOCAL_SENT_ID, LOCAL_TRASH_ID])
    expect(folders.every((folder) => folder.local)).toBe(true)
    expect(folders[2].role).toBe("trash")
  })

  it("新建文件夹落库并按顺序追加，已删除仍排最后", () => {
    const created = createLocalFolder("  资料  ")
    expect(created.name).toBe("资料")
    expect(created.local).toBe(true)
    expect(listLocalFolders().map((folder) => folder.name)).toEqual(["收件箱", "已发送", "资料", "已删除"])
  })

  it("同名复用已有文件夹，不产生重复", () => {
    const again = createLocalFolder("资料")
    expect(listLocalFolders().filter((folder) => folder.name === "资料")).toHaveLength(1)
    expect(again.id).toBe(listLocalFolders().find((folder) => folder.name === "资料")?.id)
  })

  it("重命名只改本地文件夹，重名拒绝", () => {
    const folder = createLocalFolder("临时")
    const renamed = renameLocalFolder(folder.id, "归档资料")
    expect(renamed.name).toBe("归档资料")
    expect(renamed.path).toBe("/Local/归档资料")
    expect(() => renameLocalFolder(folder.id, "资料")).toThrow("已存在同名文件夹")
  })

  it("删除文件夹会连同其中的邮件一起清掉", () => {
    const folder = createLocalFolder("待删")
    saveIncoming(folder.id, [
      {
        uid: -1,
        messageId: "m-1",
        subject: "x",
        fromName: null,
        fromAddr: null,
        to: [],
        cc: [],
        sentAt: Date.now(),
        size: 1,
        isRead: true,
        isFlagged: false,
        hasHtml: false,
        hasAttachments: false,
        snippet: ""
      }
    ])
    expect(folderUidIndex(folder.id).size).toBe(1)
    const result = deleteLocalFolder(folder.id)
    expect(result.deleted).toBe(1)
    expect(listLocalFolders().some((item) => item.id === folder.id)).toBe(false)
  })

  it("收件箱、已发送与已删除是固定文件夹：不能删除也不能重命名", () => {
    expect(() => deleteLocalFolder(LOCAL_INBOX_ID)).toThrow("不能删除")
    expect(() => deleteLocalFolder(LOCAL_SENT_ID)).toThrow("不能删除")
    expect(() => deleteLocalFolder(LOCAL_TRASH_ID)).toThrow("不能删除")
    expect(() => renameLocalFolder(LOCAL_INBOX_ID, "新收件箱")).toThrow("不能重命名")
    expect(() => renameLocalFolder(LOCAL_SENT_ID, "新已发送")).toThrow("不能重命名")
    expect(() => renameLocalFolder(LOCAL_TRASH_ID, "新已删除")).toThrow("不能重命名")
  })
})
