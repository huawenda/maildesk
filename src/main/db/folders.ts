import { randomUUID } from "node:crypto"
import type { Folder, FolderRole } from "@shared/types"
import { all, get, run } from "./index"

interface FolderRow {
  id: string
  account_id: string
  path: string
  name: string
  delimiter: string | null
  role: FolderRole
  uid_validity: number | null
  uid_next: number | null
  last_synced_uid: number
  total_count: number
  unread_count: number
  sort_order: number
  backfill_uid: number | null
  enabled: number
  local: number
  archive_account_id: string | null
}

const toFolder = (row: FolderRow): Folder => ({
  id: row.id,
  accountId: row.account_id,
  path: row.path,
  name: row.name,
  delimiter: row.delimiter,
  role: row.role,
  uidValidity: row.uid_validity,
  uidNext: row.uid_next,
  lastSyncedUid: row.last_synced_uid,
  totalCount: row.total_count,
  unreadCount: row.unread_count,
  sortOrder: row.sort_order,
  backfillUid: row.backfill_uid,
  enabled: row.enabled !== 0,
  local: row.local === 1,
  archiveAccountId: row.archive_account_id ?? null
})

const ROLE_ORDER: Record<string, number> = { inbox: 0, archive: 1, sent: 2, drafts: 3, junk: 4, trash: 5 }

export function listFolders(accountId?: string): Folder[] {
  const rows = accountId
    ? all<FolderRow>("SELECT * FROM folder WHERE account_id = ? ORDER BY sort_order ASC, name ASC", accountId)
    : all<FolderRow>("SELECT * FROM folder ORDER BY sort_order ASC, name ASC")
  return rows.map(toFolder)
}

/** MailDesk 本地账户里用户可见的文件夹（账户归档文件夹 / 自建 / 已删除）。
 *  账户归档文件夹排最前（侧栏再按当前账户过滤）；「已删除」固定排最后。 */
export function listLocalFolders(): Folder[] {
  return all<FolderRow>(
    "SELECT * FROM folder WHERE local = 1 ORDER BY CASE WHEN archive_account_id IS NOT NULL THEN 0 ELSE 1 END, CASE WHEN role = 'trash' THEN 1 ELSE 0 END, sort_order ASC, name ASC"
  ).map(toFolder)
}

export const LOCAL_ACCOUNT_ID = "maildesk-local"
/** 迁移 v14 建的本地回收站：清空本地文件夹时邮件移到这里 */
export const LOCAL_TRASH_ID = "local-trash"

/** 账户归档文件夹的显示名：优先账户邮箱；与本机已有本地文件夹重名时追加「· 归档」 */
function archiveFolderLabel(email: string, excludeId?: string): string {
  const trimmed = email.trim() || "账户归档"
  const base = trimmed.slice(0, 60)
  const taken = new Set(
    all<{ name: string }>("SELECT name FROM folder WHERE local = 1 AND id <> ?", excludeId ?? "").map(
      (row) => row.name
    )
  )
  if (!taken.has(base)) return base
  const fallbackBase = base.slice(0, 52) + " · 归档"
  let candidate = fallbackBase
  let index = 2
  while (taken.has(candidate)) candidate = fallbackBase + " " + index++
  return candidate.slice(0, 60)
}

/** 脱离账户后的归档文件夹（删除账户时保留邮件、只清 archive_account_id）是否属于这个邮箱。 */
function matchesArchiveEmail(name: string, email: string): boolean {
  const base = (email.trim() || "账户归档").slice(0, 60)
  if (name === base) return true
  const fallback = base.slice(0, 52) + " · 归档"
  return name === fallback || name.startsWith(fallback + " ")
}

/**
 * 确保某个 IMAP 账户有专属的本地归档文件夹（自动存档落点，按账户区分）。
 * 映射存 folder.archive_account_id，不依赖显示名；文件夹固定（不可重命名/删除）。
 */
export function ensureArchiveFolder(account: { id: string; email: string }): Folder {
  const existing = get<FolderRow>(
    "SELECT * FROM folder WHERE local = 1 AND archive_account_id = ?",
    account.id
  )
  if (existing) return toFolder(existing)
  // 删除账户后归档文件夹会以「无归属归档目录」保留（path 仍是 /Archive/*，archive_account_id 为 NULL）。
  // 同一邮箱重新添加时认领回这个文件夹，避免新建同名的第二个归档目录（2026-12-18 用户反馈）。
  const orphan = all<FolderRow>(
    "SELECT * FROM folder WHERE local = 1 AND archive_account_id IS NULL AND path LIKE '/Archive/%' ORDER BY sort_order ASC"
  ).find((row) => matchesArchiveEmail(row.name, account.email))
  if (orphan) {
    run(
      "UPDATE folder SET archive_account_id = ?, path = ? WHERE id = ?",
      account.id,
      `/Archive/${account.id}`,
      orphan.id
    )
    return toFolder(get<FolderRow>("SELECT * FROM folder WHERE id = ?", orphan.id) as FolderRow)
  }
  const id = randomUUID()
  run(
    `INSERT INTO folder (id, account_id, path, name, delimiter, role, uid_validity, uid_next,
       last_synced_uid, total_count, unread_count, sort_order, backfill_uid, enabled, local, archive_account_id)
     VALUES (?, ?, ?, ?, '/', NULL, NULL, NULL, 0, 0, 0,
       (SELECT COALESCE(MAX(sort_order), 1) + 1 FROM folder WHERE local = 1), NULL, 1, 1, ?)`,
    id,
    LOCAL_ACCOUNT_ID,
    `/Archive/${account.id}`,
    archiveFolderLabel(account.email),
    account.id
  )
  return toFolder(get<FolderRow>("SELECT * FROM folder WHERE id = ?", id) as FolderRow)
}

/** 账户邮箱改了：同步账户归档文件夹的显示名（只改名，不碰归档数据） */
export function syncArchiveFolderLabel(account: { id: string; email: string }): void {
  const folder = get<FolderRow>(
    "SELECT * FROM folder WHERE local = 1 AND archive_account_id = ?",
    account.id
  )
  if (!folder) return
  const label = archiveFolderLabel(account.email, folder.id)
  if (label !== folder.name) run("UPDATE folder SET name = ? WHERE id = ?", label, folder.id)
}

/** 新建本地文件夹；同名（本地范围内）直接复用，避免侧栏出现两个「参考资料」 */
export function createLocalFolder(name: string): Folder {
  const label = name.trim().slice(0, 60)
  if (!label) throw new Error("文件夹名不能为空")
  const existing = all<FolderRow>("SELECT * FROM folder WHERE local = 1 AND name = ?", label)[0]
  if (existing) return toFolder(existing)
  const paths = new Set(all<{ path: string }>("SELECT path FROM folder WHERE local = 1").map((row) => row.path))
  let path = `/Local/${label}`
  let index = 2
  while (paths.has(path)) path = `/Local/${label} (${index++})`
  const id = randomUUID()
  run(
    `INSERT INTO folder (id, account_id, path, name, delimiter, role, uid_validity, uid_next,
       last_synced_uid, total_count, unread_count, sort_order, backfill_uid, enabled, local)
     VALUES (?, ?, ?, ?, '/', NULL, NULL, NULL, 0, 0, 0,
       (SELECT COALESCE(MAX(sort_order), 1) + 1 FROM folder WHERE local = 1), NULL, 1, 1)`,
    id,
    LOCAL_ACCOUNT_ID,
    path,
    label
  )
  return toFolder(get<FolderRow>("SELECT * FROM folder WHERE id = ?", id) as FolderRow)
}

/** 重命名本地文件夹：只改本地库；收件箱/已发送/已删除是固定入口，不允许改名 */
export function renameLocalFolder(id: string, name: string): Folder {
  const label = name.trim().slice(0, 60)
  if (!label) throw new Error("文件夹名不能为空")
  const folder = get<FolderRow>("SELECT * FROM folder WHERE id = ? AND local = 1", id)
  if (!folder) throw new Error("只能重命名本地文件夹")
  if (id === LOCAL_TRASH_ID) {
    throw new Error("固定文件夹不能重命名")
  }
  if (folder.archive_account_id) throw new Error("账户归档文件夹不能重命名")
  const clash = get<FolderRow>("SELECT * FROM folder WHERE local = 1 AND name = ? AND id <> ?", label, id)
  if (clash) throw new Error("已存在同名文件夹")
  const path = `/Local/${label}`
  const pathClash = get<FolderRow>("SELECT * FROM folder WHERE local = 1 AND path = ? AND id <> ?", path, id)
  if (pathClash) throw new Error("已存在同名文件夹")
  run("UPDATE folder SET name = ?, path = ? WHERE id = ?", label, path, id)
  return toFolder(get<FolderRow>("SELECT * FROM folder WHERE id = ?", id) as FolderRow)
}

/** 删除本地文件夹（连同里面的邮件）；收件箱/已发送/已删除是固定入口，不允许删 */
export function deleteLocalFolder(id: string): { deleted: number } {
  const folder = get<FolderRow>("SELECT * FROM folder WHERE id = ? AND local = 1", id)
  if (!folder) throw new Error("只能删除本地文件夹")
  if (folder.id === LOCAL_TRASH_ID) {
    throw new Error("固定文件夹不能删除")
  }
  const row = get<{ c: number }>("SELECT COUNT(*) AS c FROM message WHERE folder_id = ?", id)
  run("DELETE FROM message WHERE folder_id = ?", id)
  run("DELETE FROM folder WHERE id = ?", id)
  return { deleted: Number(row?.c ?? 0) }
}

export function getFolder(id: string): Folder | null {
  const row = get<FolderRow>("SELECT * FROM folder WHERE id = ?", id)
  return row ? toFolder(row) : null
}

export function findFolderByPath(accountId: string, path: string): Folder | null {
  const row = get<FolderRow>("SELECT * FROM folder WHERE account_id = ? AND path = ?", accountId, path)
  return row ? toFolder(row) : null
}

/** 侧栏自建文件夹拖拽排序：按给定顺序重写 sort_order（只动 role IS NULL 的自建文件夹）。
 *  基准从 100 起，避免和系统文件夹的 ROLE_ORDER 撞在一起；refresh 时 upsertFolder 会在此基础上继续偏移。 */
export function reorderCustomFolders(ids: string[]): void {
  const unique = [...new Set(ids)]
  unique.forEach((id, index) => {
    run("UPDATE folder SET sort_order = ? WHERE id = ? AND role IS NULL", 100 + index, id)
  })
}

/** 同步完成后回写 UIDVALIDITY / UIDNEXT / 游标（upsertFolder 不碰这几列）。 */
export function updateFolderCursor(
  id: string,
  cursor: { uidValidity: number; uidNext: number; lastSyncedUid: number }
): void {
  run(
    "UPDATE folder SET uid_validity = ?, uid_next = ?, last_synced_uid = ? WHERE id = ?",
    cursor.uidValidity,
    cursor.uidNext,
    cursor.lastSyncedUid,
    id
  )
}

export function updateFolderCounts(id: string, counts: { total: number; unread: number }): void {
  run("UPDATE folder SET total_count = ?, unread_count = ? WHERE id = ?", counts.total, counts.unread, id)
}

/** 历史回溯游标：每拉完一批就回写，保证空批次（UID 空洞）也能继续往前。 */
export function updateBackfillUid(id: string, uid: number): void {
  run("UPDATE folder SET backfill_uid = ? WHERE id = ?", uid, id)
}

/**
 * 服务器上已经不存在的文件夹。
 * 先显式删邮件：外键级联删除不会触发 message 的 AFTER DELETE 触发器（FTS 会留残影）。
 */
export function deleteFolder(id: string): void {
  run("DELETE FROM message WHERE folder_id = ?", id)
  run("DELETE FROM folder WHERE id = ?", id)
}

/** UIDVALIDITY 变化后清空重拉，回溯游标一起归零。 */
export function resetBackfillUid(id: string): void {
  run("UPDATE folder SET backfill_uid = NULL WHERE id = ?", id)
}

/** 单个文件夹的启用状态：\Noselect 容器由同步层强制关闭，不参与侧栏与同步。 */
export function setFolderEnabled(id: string, enabled: boolean): void {
  run("UPDATE folder SET enabled = ? WHERE id = ?", enabled ? 1 : 0, id)
}

/**
 * 把「保存前发现」的文件夹清单落库（添加账户时用）：
 * 侧栏在首次连接前就能建树，也让向导里勾掉的文件夹不会被随后的同步重新打开。
 * `enabledPaths` 缺省时启用系统文件夹；收件箱始终启用。
 */
export function seedDiscoveredFolders(
  accountId: string,
  folders: {
    path: string
    name: string
    role: FolderRole
    delimiter: string | null
    messages: number
    unseen: number
    selectable: boolean
  }[],
  enabledPaths?: string[]
): void {
  const selected = enabledPaths ? new Set(enabledPaths) : null
  folders.forEach((item, index) => {
    const role = item.role
    const enabled =
      item.selectable &&
      (role === "inbox" || (selected ? selected.has(item.path) : role !== null))
    upsertFolder({
      id: randomUUID(),
      accountId,
      path: item.path,
      name: item.name,
      delimiter: item.delimiter,
      role,
      uidValidity: null,
      uidNext: null,
      lastSyncedUid: 0,
      totalCount: item.messages,
      unreadCount: item.unseen,
      sortOrder: role ? (ROLE_ORDER[role] ?? 10) : 100 + index,
      backfillUid: null,
      enabled,
      local: false
    })
  })
}

/** 供 M3 同步写入；role 为 null 的普通文件夹排在系统文件夹之后。 */
export function upsertFolder(folder: Folder): void {
  // 自建文件夹保留库里已有的 sort_order（拖拽排序写进去的值），不要再叠加偏移——
  // 旧写法 `50 + existing` 每次刷新都会再加 50，最终把容器顶到子文件夹后面。
  const sortOrder = folder.role ? (ROLE_ORDER[folder.role] ?? 10) : folder.sortOrder
  run(
    `INSERT INTO folder (id, account_id, path, name, delimiter, role, uid_validity, uid_next,
       last_synced_uid, total_count, unread_count, sort_order, backfill_uid, enabled, local)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
     ON CONFLICT(account_id, path) DO UPDATE SET
       name = excluded.name, delimiter = excluded.delimiter, role = excluded.role,
       uid_validity = excluded.uid_validity, uid_next = excluded.uid_next,
       total_count = excluded.total_count, unread_count = excluded.unread_count,
       sort_order = excluded.sort_order`,
    // enabled 不在 ON CONFLICT 里更新：同步刷新文件夹不能覆盖用户的选择
    folder.id,
    folder.accountId,
    folder.path,
    folder.name,
    folder.delimiter,
    folder.role,
    folder.uidValidity,
    folder.uidNext,
    folder.lastSyncedUid,
    folder.totalCount,
    folder.unreadCount,
    sortOrder,
    folder.backfillUid,
    folder.enabled ? 1 : 0
  )
}

/**
 * 保存「选择文件夹」的结果：paths 里的启用，其余隐藏；收件箱始终启用。
 * 隐藏只影响侧栏显示与后续同步，已经下载到本地的邮件保留。
 */
export function setFolderSelection(accountId: string, paths: string[]): void {
  run("UPDATE folder SET enabled = 0 WHERE account_id = ?", accountId)
  if (paths.length > 0) {
    const placeholders = paths.map(() => "?").join(",")
    run(
      `UPDATE folder SET enabled = 1 WHERE account_id = ? AND path IN (${placeholders})`,
      accountId,
      ...paths
    )
  }
  run("UPDATE folder SET enabled = 1 WHERE account_id = ? AND role = 'inbox'", accountId)
}
