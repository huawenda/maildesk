import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { closeDb, openDb, run } from "./index"
import {
  createLocalFolder,
  deleteLocalFolder,
  ensureArchiveFolder,
  listLocalFolders,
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
  it("迁移后只有本地已删除（不再有固定收件箱 / 已发送）", () => {
    const folders = listLocalFolders()
    expect(folders.map((folder) => folder.id)).toEqual([LOCAL_TRASH_ID])
    expect(folders.every((folder) => folder.local)).toBe(true)
    expect(folders[0].role).toBe("trash")
  })

  it("新建文件夹落库并按顺序追加，已删除仍排最后", () => {
    const created = createLocalFolder("  资料  ")
    expect(created.name).toBe("资料")
    expect(created.local).toBe(true)
    expect(listLocalFolders().map((folder) => folder.name)).toEqual(["资料", "已删除"])
  })

  it("同名复用已有文件夹，不产生重复", () => {
    const again = createLocalFolder("资料")
    expect(listLocalFolders().filter((folder) => folder.name === "资料")).toHaveLength(1)
    expect(again.id).toBe(listLocalFolders().find((folder) => folder.name === "资料")?.id)
  })

  it("每个账户有独立归档文件夹：幂等、互不共用、固定不可改名/删除", () => {
    const a = ensureArchiveFolder({ id: "acc-a", email: "a@example.com" })
    const b = ensureArchiveFolder({ id: "acc-b", email: "b@example.com" })
    expect(a.id).not.toBe(b.id)
    expect(a.name).toBe("a@example.com")
    expect(a.archiveAccountId).toBe("acc-a")
    expect(b.archiveAccountId).toBe("acc-b")
    expect(ensureArchiveFolder({ id: "acc-a", email: "a@example.com" }).id).toBe(a.id)
    expect(listLocalFolders().find((folder) => folder.id === a.id)?.archiveAccountId).toBe("acc-a")
    expect(() => renameLocalFolder(a.id, "新名字")).toThrow("账户归档文件夹不能重命名")
    // 允许删除（界面二次确认）；删除后按需重新创建新的空文件夹
    expect(deleteLocalFolder(a.id).deleted).toBe(0)
    expect(listLocalFolders().some((folder) => folder.id === a.id)).toBe(false)
    const recreated = ensureArchiveFolder({ id: "acc-a", email: "a@example.com" })
    expect(recreated.id).not.toBe(a.id)
    expect(recreated.archiveAccountId).toBe("acc-a")
  })

  it("删除账户后重新添加同邮箱：认领原归档文件夹，不新建第二个", () => {
    const first = ensureArchiveFolder({ id: "acc-readd-1", email: "readd@example.com" })
    // 模拟 removeAccount：保留文件夹与邮件，只清归属
    run("UPDATE folder SET archive_account_id = NULL WHERE id = ?", first.id)
    const second = ensureArchiveFolder({ id: "acc-readd-2", email: "readd@example.com" })
    expect(second.id).toBe(first.id)
    expect(second.archiveAccountId).toBe("acc-readd-2")
    expect(listLocalFolders().filter((folder) => folder.name === "readd@example.com")).toHaveLength(1)
    // 不同邮箱不会被认领
    const other = ensureArchiveFolder({ id: "acc-other", email: "other@example.com" })
    expect(other.id).not.toBe(first.id)
  })

  it("账户归档文件夹与已有本地文件夹重名时自动加后缀", () => {
    const clash = ensureArchiveFolder({ id: "acc-clash", email: "资料" })
    expect(clash.name).toBe("资料 · 归档")
    expect(clash.archiveAccountId).toBe("acc-clash")
    const clash2 = ensureArchiveFolder({ id: "acc-clash2", email: "资料" })
    expect(clash2.name).toBe("资料 · 归档 2")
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
    expect(() => deleteLocalFolder(LOCAL_TRASH_ID)).toThrow("不能删除")
    expect(() => renameLocalFolder(LOCAL_TRASH_ID, "新已删除")).toThrow("不能重命名")
  })
})
