import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { all, closeDb, openDb, run } from "./index"
import { listFolders, seedDiscoveredFolders } from "./folders"

const dir = mkdtempSync(join(tmpdir(), "maildesk-first-connect-"))

beforeAll(() => {
  openDb(dir)
  run(
    `INSERT INTO account (id, email, display_name, imap_host, imap_port, security, username, accent, created_at, sync_days)
     VALUES ('acc-1', 'a@example.com', NULL, 'imap.example.com', 993, 'tls', 'a@example.com', NULL, 1, 90),
            ('acc-2', 'b@example.com', NULL, 'imap.example.com', 993, 'tls', 'b@example.com', NULL, 2, NULL)`
  )
})

afterAll(() => {
  closeDb()
  rmSync(dir, { recursive: true, force: true })
})

const discovered = [
  { path: "INBOX", name: "INBOX", role: "inbox" as const, delimiter: "/", messages: 112, unseen: 4, selectable: true },
  { path: "Sent", name: "Sent", role: "sent" as const, delimiter: "/", messages: 16, unseen: 0, selectable: true },
  {
    path: "Others",
    name: "Others",
    role: null,
    delimiter: "/",
    messages: 0,
    unseen: 0,
    selectable: false
  },
  { path: "Others/测试1", name: "测试1", role: null, delimiter: "/", messages: 6, unseen: 1, selectable: true },
  { path: "Others/测试2", name: "测试2", role: null, delimiter: "/", messages: 3, unseen: 0, selectable: true }
]

describe("添加账户向导的文件夹落库", () => {
  it("v21 迁移给 account 补上 sync_days", () => {
    const columns = all<{ name: string }>("PRAGMA table_info(account)")
    expect(columns.some((column) => column.name === "sync_days")).toBe(true)
    const row = all<{ sync_days: number | null }>("SELECT sync_days FROM account WHERE id = 'acc-1'")[0]
    expect(row.sync_days).toBe(90)
  })

  it("按勾选启用文件夹，未勾选的隐藏，\\Noselect 容器始终关闭", () => {
    seedDiscoveredFolders("acc-1", discovered, ["INBOX", "Others/测试1"])
    const folders = listFolders("acc-1")
    const byPath = new Map(folders.map((folder) => [folder.path, folder]))
    expect(byPath.get("INBOX")?.enabled).toBe(true)
    expect(byPath.get("Others/测试1")?.enabled).toBe(true)
    expect(byPath.get("Sent")?.enabled).toBe(false)
    expect(byPath.get("Others/测试2")?.enabled).toBe(false)
    // 容器没有可同步邮件：即使勾选也不参与同步
    expect(byPath.get("Others")?.enabled).toBe(false)
    // 清单数据来自发现阶段的 STATUS，侧栏在首次连接前就有计数
    expect(byPath.get("INBOX")?.totalCount).toBe(112)
    expect(byPath.get("INBOX")?.unreadCount).toBe(4)
  })

  it("不带 enabledPaths 时系统文件夹默认启用、自建文件夹默认隐藏", () => {
    seedDiscoveredFolders("acc-2", discovered)
    const byPath = new Map(listFolders("acc-2").map((folder) => [folder.path, folder]))
    expect(byPath.get("INBOX")?.enabled).toBe(true)
    expect(byPath.get("Sent")?.enabled).toBe(true)
    expect(byPath.get("Others/测试1")?.enabled).toBe(false)
  })
})
