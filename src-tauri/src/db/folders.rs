use rusqlite::types::Value as SqlValue;
use rusqlite::{params, params_from_iter, Connection, Row};
use serde::Serialize;
use uuid::Uuid;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Folder {
    pub id: String,
    pub account_id: String,
    pub path: String,
    pub name: String,
    pub delimiter: Option<String>,
    pub role: Option<String>,
    pub uid_validity: Option<i64>,
    pub uid_next: Option<i64>,
    pub last_synced_uid: i64,
    pub total_count: i64,
    pub unread_count: i64,
    pub sort_order: i64,
    pub backfill_uid: Option<i64>,
    pub enabled: bool,
    pub local: bool,
}

pub const LOCAL_ACCOUNT_ID: &str = "maildesk-local";
pub const LOCAL_INBOX_ID: &str = "local-inbox";
pub const LOCAL_SENT_ID: &str = "local-sent";
pub const LOCAL_TRASH_ID: &str = "local-trash";

fn from_row(row: &Row) -> rusqlite::Result<Folder> {
    Ok(Folder {
        id: row.get("id")?,
        account_id: row.get("account_id")?,
        path: row.get("path")?,
        name: row.get("name")?,
        delimiter: row.get("delimiter")?,
        role: row.get("role")?,
        uid_validity: row.get("uid_validity")?,
        uid_next: row.get("uid_next")?,
        last_synced_uid: row.get::<_, Option<i64>>("last_synced_uid")?.unwrap_or(0),
        total_count: row.get::<_, Option<i64>>("total_count")?.unwrap_or(0),
        unread_count: row.get::<_, Option<i64>>("unread_count")?.unwrap_or(0),
        sort_order: row.get::<_, Option<i64>>("sort_order")?.unwrap_or(0),
        backfill_uid: row.get("backfill_uid")?,
        enabled: row.get::<_, i64>("enabled").unwrap_or(1) != 0,
        local: row.get::<_, i64>("local").unwrap_or(0) == 1,
    })
}

pub fn list(conn: &Connection, account_id: Option<&str>) -> Result<Vec<Folder>, String> {
    let (sql, params_vec): (&str, Vec<SqlValue>) = match account_id {
        Some(id) => (
            "SELECT * FROM folder WHERE account_id = ? ORDER BY sort_order ASC, name ASC",
            vec![SqlValue::Text(id.to_string())],
        ),
        None => (
            "SELECT * FROM folder ORDER BY sort_order ASC, name ASC",
            Vec::new(),
        ),
    };
    let mut stmt = conn.prepare(sql).map_err(super::db_err)?;
    let rows = stmt
        .query_map(params_from_iter(params_vec), from_row)
        .map_err(super::db_err)?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(super::db_err)
}

/// 「已删除」固定排最后，新建的自建文件夹排在它前面。
pub fn list_local(conn: &Connection) -> Result<Vec<Folder>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT * FROM folder WHERE local = 1 \
             ORDER BY CASE WHEN role = 'trash' THEN 1 ELSE 0 END, sort_order ASC, name ASC",
        )
        .map_err(super::db_err)?;
    let rows = stmt.query_map([], from_row).map_err(super::db_err)?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(super::db_err)
}

pub fn get(conn: &Connection, id: &str) -> Result<Option<Folder>, String> {
    let mut stmt = conn
        .prepare("SELECT * FROM folder WHERE id = ?")
        .map_err(super::db_err)?;
    let mut rows = stmt.query_map(params![id], from_row).map_err(super::db_err)?;
    match rows.next() {
        Some(Ok(folder)) => Ok(Some(folder)),
        Some(Err(error)) => Err(super::db_err(error)),
        None => Ok(None),
    }
}

pub fn find_by_path(
    conn: &Connection,
    account_id: &str,
    path: &str,
) -> Result<Option<Folder>, String> {
    let mut stmt = conn
        .prepare("SELECT * FROM folder WHERE account_id = ? AND path = ?")
        .map_err(super::db_err)?;
    let mut rows = stmt
        .query_map(params![account_id, path], from_row)
        .map_err(super::db_err)?;
    match rows.next() {
        Some(Ok(folder)) => Ok(Some(folder)),
        Some(Err(error)) => Err(super::db_err(error)),
        None => Ok(None),
    }
}

/// 同步层写库用的字段（id 由调用方保留已有值或新建）。
pub struct UpsertFolder {
    pub id: String,
    pub account_id: String,
    pub path: String,
    pub name: String,
    pub delimiter: Option<String>,
    pub role: Option<String>,
    pub uid_validity: Option<i64>,
    pub uid_next: Option<i64>,
    pub last_synced_uid: i64,
    pub total_count: i64,
    pub unread_count: i64,
    pub sort_order: i64,
    pub backfill_uid: Option<i64>,
    pub enabled: bool,
}

/// 与 `src/main/db/folders.ts` 的 upsertFolder 一致：enabled 不在 ON CONFLICT 里更新，
/// 同步刷新不能覆盖用户「选择文件夹」的结果。
pub fn upsert(conn: &Connection, folder: &UpsertFolder) -> Result<(), String> {
    conn.execute(
        "INSERT INTO folder (id, account_id, path, name, delimiter, role, uid_validity, uid_next,
           last_synced_uid, total_count, unread_count, sort_order, backfill_uid, enabled, local)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
         ON CONFLICT(account_id, path) DO UPDATE SET
           name = excluded.name, delimiter = excluded.delimiter, role = excluded.role,
           uid_validity = excluded.uid_validity, uid_next = excluded.uid_next,
           total_count = excluded.total_count, unread_count = excluded.unread_count,
           sort_order = excluded.sort_order",
        params![
            folder.id,
            folder.account_id,
            folder.path,
            folder.name,
            folder.delimiter,
            folder.role,
            folder.uid_validity,
            folder.uid_next,
            folder.last_synced_uid,
            folder.total_count,
            folder.unread_count,
            folder.sort_order,
            folder.backfill_uid,
            if folder.enabled { 1 } else { 0 }
        ],
    )
    .map(|_| ())
    .map_err(super::db_err)
}

pub fn set_enabled(conn: &Connection, id: &str, enabled: bool) -> Result<(), String> {
    conn.execute(
        "UPDATE folder SET enabled = ? WHERE id = ?",
        params![if enabled { 1 } else { 0 }, id],
    )
    .map(|_| ())
    .map_err(super::db_err)
}

/// 同步完成后回写 UIDVALIDITY / UIDNEXT / 游标。
pub fn update_cursor(
    conn: &Connection,
    id: &str,
    uid_validity: Option<i64>,
    uid_next: Option<i64>,
    last_synced_uid: i64,
) -> Result<(), String> {
    conn.execute(
        "UPDATE folder SET uid_validity = ?, uid_next = ?, last_synced_uid = ? WHERE id = ?",
        params![uid_validity, uid_next, last_synced_uid, id],
    )
    .map(|_| ())
    .map_err(super::db_err)
}

/// UIDVALIDITY 变化后清空重拉，回溯游标一起归零。
pub fn reset_backfill_uid(conn: &Connection, id: &str) -> Result<(), String> {
    conn.execute(
        "UPDATE folder SET backfill_uid = NULL WHERE id = ?",
        params![id],
    )
    .map(|_| ())
    .map_err(super::db_err)
}

/// 历史回溯游标：`NULL` = 还没开始（用本地最小 UID 推算）；`>= 1` = 继续往前翻；`0` = 已到底。
pub fn set_backfill_uid(conn: &Connection, id: &str, value: Option<i64>) -> Result<(), String> {
    conn.execute(
        "UPDATE folder SET backfill_uid = ? WHERE id = ?",
        params![value, id],
    )
    .map(|_| ())
    .map_err(super::db_err)
}

/// 服务器上已经不存在的文件夹。先显式删邮件：外键级联不会触发 message 的 AFTER DELETE
/// 触发器，FTS 会留残影（与 Electron 侧同一处理）。
pub fn delete_folder(conn: &Connection, id: &str) -> Result<(), String> {
    conn.execute("DELETE FROM message WHERE folder_id = ?", params![id])
        .map_err(super::db_err)?;
    conn.execute("DELETE FROM folder WHERE id = ?", params![id])
        .map(|_| ())
        .map_err(super::db_err)
}

fn require_folder(conn: &Connection, id: &str) -> Result<Folder, String> {
    get(conn, id)?.ok_or_else(|| "not-found: folder".to_string())
}

pub fn create_local(conn: &Connection, name: &str) -> Result<Folder, String> {
    let label: String = name.trim().chars().take(60).collect();
    if label.is_empty() {
        return Err("bad-request: 文件夹名不能为空".to_string());
    }
    // 同名（本地范围内）直接复用，避免侧栏出现两个「参考资料」
    if let Some(existing) = conn
        .query_row(
            "SELECT * FROM folder WHERE local = 1 AND name = ?",
            params![label],
            from_row,
        )
        .ok()
    {
        return Ok(existing);
    }
    let mut stmt = conn
        .prepare("SELECT path FROM folder WHERE local = 1")
        .map_err(super::db_err)?;
    let used: std::collections::HashSet<String> = stmt
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(super::db_err)?
        .collect::<rusqlite::Result<_>>()
        .map_err(super::db_err)?;
    let mut path = format!("/Local/{label}");
    let mut index = 2;
    while used.contains(&path) {
        path = format!("/Local/{label} ({index})");
        index += 1;
    }
    let id = Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO folder (id, account_id, path, name, delimiter, role, uid_validity, uid_next,
           last_synced_uid, total_count, unread_count, sort_order, backfill_uid, enabled, local)
         VALUES (?, ?, ?, ?, '/', NULL, NULL, NULL, 0, 0, 0,
           (SELECT COALESCE(MAX(sort_order), 1) + 1 FROM folder WHERE local = 1), NULL, 1, 1)",
        params![id, LOCAL_ACCOUNT_ID, path, label],
    )
    .map_err(super::db_err)?;
    require_folder(conn, &id)
}

pub fn rename_local(conn: &Connection, id: &str, name: &str) -> Result<Folder, String> {
    let label: String = name.trim().chars().take(60).collect();
    if label.is_empty() {
        return Err("bad-request: 文件夹名不能为空".to_string());
    }
    let folder = require_folder(conn, id)?;
    if !folder.local {
        return Err("bad-request: 只能重命名本地文件夹".to_string());
    }
    if id == LOCAL_INBOX_ID || id == LOCAL_SENT_ID || id == LOCAL_TRASH_ID {
        return Err("bad-request: 固定文件夹不能重命名".to_string());
    }
    let clash: Option<i64> = conn
        .query_row(
            "SELECT 1 FROM folder WHERE local = 1 AND name = ? AND id <> ?",
            params![label, id],
            |row| row.get(0),
        )
        .ok();
    if clash.is_some() {
        return Err("bad-request: 已存在同名文件夹".to_string());
    }
    let path = format!("/Local/{label}");
    let path_clash: Option<i64> = conn
        .query_row(
            "SELECT 1 FROM folder WHERE local = 1 AND path = ? AND id <> ?",
            params![path, id],
            |row| row.get(0),
        )
        .ok();
    if path_clash.is_some() {
        return Err("bad-request: 已存在同名文件夹".to_string());
    }
    conn.execute(
        "UPDATE folder SET name = ?, path = ? WHERE id = ?",
        params![label, path, id],
    )
    .map_err(super::db_err)?;
    require_folder(conn, id)
}

pub fn delete_local(conn: &Connection, id: &str) -> Result<i64, String> {
    let folder = require_folder(conn, id)?;
    if !folder.local {
        return Err("bad-request: 只能删除本地文件夹".to_string());
    }
    if id == LOCAL_INBOX_ID || id == LOCAL_SENT_ID || id == LOCAL_TRASH_ID {
        return Err("bad-request: 固定文件夹不能删除".to_string());
    }
    let deleted: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM message WHERE folder_id = ?",
            params![id],
            |row| row.get(0),
        )
        .map_err(super::db_err)?;
    conn.execute("DELETE FROM message WHERE folder_id = ?", params![id])
        .map_err(super::db_err)?;
    conn.execute("DELETE FROM folder WHERE id = ?", params![id])
        .map_err(super::db_err)?;
    Ok(deleted)
}

/// 侧栏自建文件夹拖拽排序：基准从 100 起，避免和系统文件夹的 ROLE_ORDER 撞在一起。
pub fn reorder(conn: &Connection, ids: &[String]) -> Result<(), String> {
    let mut seen = std::collections::HashSet::new();
    let mut index = 0i64;
    for id in ids {
        if !seen.insert(id) {
            continue;
        }
        conn.execute(
            "UPDATE folder SET sort_order = ? WHERE id = ? AND role IS NULL",
            params![100 + index, id],
        )
        .map_err(super::db_err)?;
        index += 1;
    }
    Ok(())
}

/// 保存「选择文件夹」的结果：paths 里的启用，其余隐藏；收件箱始终启用。
pub fn set_selection(conn: &Connection, account_id: &str, paths: &[String]) -> Result<(), String> {
    conn.execute(
        "UPDATE folder SET enabled = 0 WHERE account_id = ?",
        params![account_id],
    )
    .map_err(super::db_err)?;
    if !paths.is_empty() {
        let placeholders = paths.iter().map(|_| "?").collect::<Vec<_>>().join(",");
        let sql = format!("UPDATE folder SET enabled = 1 WHERE account_id = ? AND path IN ({placeholders})");
        let mut values: Vec<SqlValue> = Vec::with_capacity(paths.len() + 1);
        values.push(SqlValue::Text(account_id.to_string()));
        values.extend(paths.iter().cloned().map(SqlValue::Text));
        conn.execute(&sql, params_from_iter(values))
            .map_err(super::db_err)?;
    }
    conn.execute(
        "UPDATE folder SET enabled = 1 WHERE account_id = ? AND role = 'inbox'",
        params![account_id],
    )
    .map_err(super::db_err)?;
    Ok(())
}
