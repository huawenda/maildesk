use std::collections::HashMap;

use rusqlite::types::Value as SqlValue;
use rusqlite::{params, params_from_iter, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Address {
    pub name: String,
    pub address: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Attachment {
    pub id: String,
    pub message_id: String,
    pub filename: Option<String>,
    pub mime: Option<String>,
    pub size: Option<i64>,
    pub content_id: Option<String>,
    pub local_path: Option<String>,
    pub cached_at: Option<i64>,
    pub part: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageSummary {
    pub id: String,
    pub folder_id: String,
    pub uid: i64,
    pub message_id: Option<String>,
    pub subject: Option<String>,
    pub from_name: Option<String>,
    pub from_addr: Option<String>,
    pub to: Vec<Address>,
    pub cc: Vec<Address>,
    pub sent_at: Option<i64>,
    pub size: Option<i64>,
    pub is_read: bool,
    pub is_flagged: bool,
    pub has_html: bool,
    pub has_attachments: bool,
    pub snippet: Option<String>,
    pub archived_at: Option<i64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageDetail {
    #[serde(flatten)]
    pub summary: MessageSummary,
    pub body_text: Option<String>,
    pub body_html: Option<String>,
    pub attachments: Vec<Attachment>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderUsage {
    pub folder_id: String,
    pub count: i64,
    pub bytes: i64,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SearchOptions {
    #[serde(default)]
    pub folder_id: Option<String>,
    #[serde(default)]
    pub account_id: Option<String>,
    #[serde(default)]
    pub limit: Option<i64>,
    #[serde(default)]
    pub scope: Option<String>,
}

/// 列表只读摘要列：`SELECT *` 会把 body_html（上限 24MB）也读出来，切文件夹会明显变慢。
const SUMMARY_COLUMNS: &str = "m.id, m.folder_id, m.uid, m.message_id, m.subject, m.from_name, \
  m.from_addr, m.to_json, m.cc_json, m.sent_at, m.size, m.is_read, m.is_flagged, m.has_html, \
  m.has_attachments, m.snippet, m.archived_at";

fn parse_addresses(raw: Option<String>) -> Vec<Address> {
    let Some(text) = raw else {
        return Vec::new();
    };
    let Ok(Value::Array(items)) = serde_json::from_str::<Value>(&text) else {
        return Vec::new();
    };
    items
        .into_iter()
        .filter_map(|item| {
            let object = item.as_object()?;
            if !object.contains_key("address") {
                return None;
            }
            Some(Address {
                name: object
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string(),
                address: object
                    .get("address")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string(),
            })
        })
        .collect()
}

fn summary_from_row(row: &Row) -> rusqlite::Result<MessageSummary> {
    Ok(MessageSummary {
        id: row.get(0)?,
        folder_id: row.get(1)?,
        uid: row.get(2)?,
        message_id: row.get(3)?,
        subject: row.get(4)?,
        from_name: row.get(5)?,
        from_addr: row.get(6)?,
        to: parse_addresses(row.get(7)?),
        cc: parse_addresses(row.get(8)?),
        sent_at: row.get(9)?,
        size: row.get(10)?,
        is_read: row.get::<_, i64>(11)? != 0,
        is_flagged: row.get::<_, i64>(12)? != 0,
        has_html: row.get::<_, i64>(13)? != 0,
        has_attachments: row.get::<_, i64>(14)? != 0,
        snippet: row.get(15)?,
        archived_at: row.get(16)?,
    })
}

fn attachment_from_row(row: &Row) -> rusqlite::Result<Attachment> {
    Ok(Attachment {
        id: row.get("id")?,
        message_id: row.get("message_id")?,
        filename: row.get("filename")?,
        mime: row.get("mime")?,
        size: row.get("size")?,
        content_id: row.get("content_id")?,
        local_path: row.get("local_path")?,
        cached_at: row.get("cached_at")?,
        part: row.get("part")?,
    })
}

pub fn list(conn: &Connection, folder_id: &str) -> Result<Vec<MessageSummary>, String> {
    let sql = format!(
        "SELECT {SUMMARY_COLUMNS} FROM message m WHERE m.folder_id = ? \
         ORDER BY m.sent_at DESC, m.rowid DESC"
    );
    let mut stmt = conn.prepare(&sql).map_err(super::db_err)?;
    let rows = stmt
        .query_map(params![folder_id], summary_from_row)
        .map_err(super::db_err)?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(super::db_err)
}

pub fn summary(conn: &Connection, id: &str) -> Result<Option<MessageSummary>, String> {
    let sql = format!("SELECT {SUMMARY_COLUMNS} FROM message m WHERE m.id = ?");
    let mut stmt = conn.prepare(&sql).map_err(super::db_err)?;
    let mut rows = stmt
        .query_map(params![id], summary_from_row)
        .map_err(super::db_err)?;
    match rows.next() {
        Some(Ok(item)) => Ok(Some(item)),
        Some(Err(error)) => Err(super::db_err(error)),
        None => Ok(None),
    }
}

pub fn get(conn: &Connection, id: &str) -> Result<MessageDetail, String> {
    let detail_columns = format!("{SUMMARY_COLUMNS}, m.body_text, m.body_html");
    let sql = format!("SELECT {detail_columns} FROM message m WHERE m.id = ?");
    let mut stmt = conn.prepare(&sql).map_err(super::db_err)?;
    let mut rows = stmt.query(params![id]).map_err(super::db_err)?;
    let Some(row) = rows.next().map_err(super::db_err)? else {
        return Err("not-found: message".to_string());
    };
    let summary = summary_from_row(row).map_err(super::db_err)?;
    let body_text: Option<String> = row.get(17).map_err(super::db_err)?;
    let body_html: Option<String> = row.get(18).map_err(super::db_err)?;
    drop(rows);
    drop(stmt);

    let mut attachments_stmt = conn
        .prepare("SELECT * FROM attachment WHERE message_id = ? ORDER BY filename ASC")
        .map_err(super::db_err)?;
    let attachments = attachments_stmt
        .query_map(params![id], attachment_from_row)
        .map_err(super::db_err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(super::db_err)?;

    Ok(MessageDetail {
        summary,
        body_text,
        body_html,
        attachments,
    })
}

/// 删除文件夹 / UIDVALIDITY 变化前先取 id：附件缓存按 messageId 建目录，要跟着删。
pub fn ids_in_folder(conn: &Connection, folder_id: &str) -> Result<Vec<String>, String> {
    let mut stmt = conn
        .prepare("SELECT id FROM message WHERE folder_id = ?")
        .map_err(super::db_err)?;
    let rows = stmt
        .query_map(params![folder_id], |row| row.get::<_, String>(0))
        .map_err(super::db_err)?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(super::db_err)
}

/// 同步层交给数据层的原始字段，id / folder_id 由这里补齐。
pub struct Incoming {
    pub uid: i64,
    pub message_id: Option<String>,
    pub subject: Option<String>,
    pub from_name: Option<String>,
    pub from_addr: Option<String>,
    pub to: Vec<Address>,
    pub cc: Vec<Address>,
    pub sent_at: Option<i64>,
    pub size: Option<i64>,
    pub is_read: bool,
    pub is_flagged: bool,
}

const INSERT_INCOMING: &str =
    "INSERT INTO message (id, folder_id, uid, message_id, subject, from_name, from_addr, to_json, cc_json, \
     sent_at, size, is_read, is_flagged, has_html, has_attachments, snippet) \
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, NULL) \
     ON CONFLICT(folder_id, uid) DO UPDATE SET \
     message_id = excluded.message_id, subject = excluded.subject, from_name = excluded.from_name, \
     from_addr = excluded.from_addr, to_json = excluded.to_json, cc_json = excluded.cc_json, \
     sent_at = excluded.sent_at, size = excluded.size, is_read = excluded.is_read, \
     is_flagged = excluded.is_flagged";

/// 批量写入一批 UID，返回新增条数（已存在的只更新 flags / 摘要）。
/// 已落库的正文不会被覆盖，避免重复同步冲掉懒加载内容。
pub fn save_incoming(
    conn: &Connection,
    folder_id: &str,
    items: &[Incoming],
) -> Result<usize, String> {
    if items.is_empty() {
        return Ok(0);
    }
    conn.execute_batch("BEGIN").map_err(super::db_err)?;
    let result = (|| -> Result<usize, String> {
        let mut existing = std::collections::HashSet::new();
        for chunk in items.chunks(200) {
            let placeholders = chunk.iter().map(|_| "?").collect::<Vec<_>>().join(",");
            let sql = format!(
                "SELECT uid FROM message WHERE folder_id = ? AND uid IN ({placeholders})"
            );
            let mut values: Vec<SqlValue> = Vec::with_capacity(chunk.len() + 1);
            values.push(SqlValue::Text(folder_id.to_string()));
            values.extend(chunk.iter().map(|item| SqlValue::Integer(item.uid)));
            let mut stmt = conn.prepare(&sql).map_err(super::db_err)?;
            let rows = stmt
                .query_map(params_from_iter(values), |row| row.get::<_, i64>(0))
                .map_err(super::db_err)?;
            for row in rows {
                existing.insert(row.map_err(super::db_err)?);
            }
        }
        let mut stmt = conn.prepare(INSERT_INCOMING).map_err(super::db_err)?;
        for item in items {
            stmt.execute(params![
                uuid::Uuid::new_v4().to_string(),
                folder_id,
                item.uid,
                item.message_id,
                item.subject,
                item.from_name,
                item.from_addr,
                serde_json::to_string(&item.to).unwrap_or_else(|_| "[]".to_string()),
                serde_json::to_string(&item.cc).unwrap_or_else(|_| "[]".to_string()),
                item.sent_at,
                item.size,
                if item.is_read { 1 } else { 0 },
                if item.is_flagged { 1 } else { 0 }
            ])
            .map_err(super::db_err)?;
        }
        Ok(items.iter().filter(|item| !existing.contains(&item.uid)).count())
    })();
    match result {
        Ok(count) => {
            conn.execute_batch("COMMIT").map_err(super::db_err)?;
            Ok(count)
        }
        Err(error) => {
            let _ = conn.execute_batch("ROLLBACK");
            Err(error)
        }
    }
}

/// UIDVALIDITY 变化：服务器 UID 全部失效，整箱重拉。本地归档的行是唯一副本，必须留下，
/// 但它们原来的 UID 可能与新 UID 撞车 —— 先改成大负数，再清掉非归档行。
pub fn reset_after_uid_validity(conn: &Connection, folder_id: &str) -> Result<(), String> {
    conn.execute_batch("BEGIN").map_err(super::db_err)?;
    let step = (|| -> Result<(), String> {
        let mut stmt = conn
            .prepare("SELECT id, rowid FROM message WHERE folder_id = ? AND archived_at IS NOT NULL")
            .map_err(super::db_err)?;
        let rows = stmt
            .query_map(params![folder_id], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
            })
            .map_err(super::db_err)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(super::db_err)?;
        drop(stmt);
        for (id, rowid) in rows {
            conn.execute(
                "UPDATE message SET uid = ? WHERE id = ?",
                params![-(1_000_000_000 + rowid), id],
            )
            .map_err(super::db_err)?;
        }
        conn.execute(
            "DELETE FROM message WHERE folder_id = ? AND archived_at IS NULL",
            params![folder_id],
        )
        .map_err(super::db_err)?;
        Ok(())
    })();
    match step {
        Ok(()) => {
            conn.execute_batch("COMMIT").map_err(super::db_err)?;
            Ok(())
        }
        Err(error) => {
            let _ = conn.execute_batch("ROLLBACK");
            Err(error)
        }
    }
}

/// 解析正文后要写入的附件元数据（part 暂不写，下载能力在 M3 后续补）。
pub struct ParsedAttachment {
    pub filename: Option<String>,
    pub mime: Option<String>,
    pub size: Option<i64>,
    pub content_id: Option<String>,
}

/// 写入正文与附件元数据；摘要只在正文非空时覆盖已有的空值。
pub fn set_parsed_body(
    conn: &Connection,
    id: &str,
    text: &str,
    html: Option<&str>,
    attachments: &[ParsedAttachment],
) -> Result<(), String> {
    let snippet: String = text
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(120)
        .collect();
    conn.execute_batch("BEGIN").map_err(super::db_err)?;
    let step = (|| -> Result<(), String> {
        conn.execute(
            "UPDATE message SET body_text = ?, body_html = ?, has_html = ?, has_attachments = ?, \
             snippet = CASE WHEN snippet IS NULL OR snippet = '' THEN ? ELSE snippet END WHERE id = ?",
            params![
                text,
                html,
                if html.is_some() { 1 } else { 0 },
                if attachments.is_empty() { 0 } else { 1 },
                if snippet.is_empty() { None } else { Some(snippet) },
                id
            ],
        )
        .map_err(super::db_err)?;
        conn.execute(
            "DELETE FROM attachment WHERE message_id = ?",
            params![id],
        )
        .map_err(super::db_err)?;
        let mut stmt = conn
            .prepare(
                "INSERT INTO attachment (id, message_id, filename, mime, size, content_id, local_path, part) \
                 VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)",
            )
            .map_err(super::db_err)?;
        for item in attachments {
            stmt.execute(params![
                uuid::Uuid::new_v4().to_string(),
                id,
                item.filename,
                item.mime,
                item.size,
                item.content_id
            ])
            .map_err(super::db_err)?;
        }
        Ok(())
    })();
    match step {
        Ok(()) => {
            conn.execute_batch("COMMIT").map_err(super::db_err)?;
            Ok(())
        }
        Err(error) => {
            let _ = conn.execute_batch("ROLLBACK");
            Err(error)
        }
    }
}

/// 当前邮件是否已有可用正文（懒加载判断用）。
pub fn has_body(conn: &Connection, id: &str) -> Result<bool, String> {
    let value: Option<Option<String>> = conn
        .query_row(
            "SELECT body_text FROM message WHERE id = ?",
            params![id],
            |row| row.get(0),
        )
        .optional()
        .map_err(super::db_err)?;
    Ok(matches!(value, Some(Some(_))))
}

pub struct UidRow {
    pub id: String,
    pub uid: i64,
    pub is_read: bool,
    pub is_flagged: bool,
    pub archived: bool,
}

/// 对账用：把文件夹里所有已落库邮件的 UID 与标记索引出来。
pub fn folder_uid_rows(conn: &Connection, folder_id: &str) -> Result<Vec<UidRow>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, uid, is_read, is_flagged, archived_at FROM message WHERE folder_id = ?",
        )
        .map_err(super::db_err)?;
    let rows = stmt
        .query_map(params![folder_id], |row| {
            Ok(UidRow {
                id: row.get(0)?,
                uid: row.get(1)?,
                is_read: row.get::<_, i64>(2)? != 0,
                is_flagged: row.get::<_, i64>(3)? != 0,
                archived: row.get::<_, Option<i64>>(4)?.is_some(),
            })
        })
        .map_err(super::db_err)?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(super::db_err)
}

/// 账户维度统计（同步面板用）：本地封数 / 未读 / 缺正文。
pub fn account_totals(conn: &Connection, account_id: &str) -> Result<(i64, i64, i64), String> {
    conn.query_row(
        "SELECT COUNT(m.id),
                COALESCE(SUM(CASE WHEN m.is_read = 0 THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN m.body_text IS NULL AND m.body_html IS NULL THEN 1 ELSE 0 END), 0)
           FROM message m JOIN folder f ON f.id = m.folder_id
          WHERE f.account_id = ?",
        params![account_id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )
    .map_err(super::db_err)
}

/// 文件夹里本地最小 UID（历史回溯的起点推算；空箱返回 None）。
pub fn oldest_uid(conn: &Connection, folder_id: &str) -> Result<Option<i64>, String> {
    conn.query_row(
        "SELECT MIN(uid) FROM message WHERE folder_id = ? AND uid > 0",
        params![folder_id],
        |row| row.get(0),
    )
    .map_err(super::db_err)
}

/// 还没有正文的行（后台正文链按最近优先补）。
/// `days > 0` 时只取最近这些天的邮件，更早的点开时再懒加载。
pub fn needing_body_ids(
    conn: &Connection,
    limit: i64,
    days: i64,
) -> Result<Vec<String>, String> {
    let cutoff = (days > 0).then(|| now() - days * 86_400_000);
    let ids: Vec<String> = match cutoff {
        Some(cutoff) => {
            let mut stmt = conn
                .prepare(
                    "SELECT id FROM message \
                     WHERE body_text IS NULL AND body_html IS NULL \
                       AND (sent_at IS NULL OR sent_at >= ?) \
                     ORDER BY sent_at DESC, rowid DESC LIMIT ?",
                )
                .map_err(super::db_err)?;
            let rows = stmt
                .query_map(params![cutoff, limit], |row| row.get::<_, String>(0))
                .map_err(super::db_err)?;
            rows.collect::<rusqlite::Result<Vec<_>>>()
                .map_err(super::db_err)?
        }
        None => {
            let mut stmt = conn
                .prepare(
                    "SELECT id FROM message \
                     WHERE body_text IS NULL AND body_html IS NULL \
                     ORDER BY sent_at DESC, rowid DESC LIMIT ?",
                )
                .map_err(super::db_err)?;
            let rows = stmt
                .query_map(params![limit], |row| row.get::<_, String>(0))
                .map_err(super::db_err)?;
            rows.collect::<rusqlite::Result<Vec<_>>>()
                .map_err(super::db_err)?
        }
    };
    Ok(ids)
}

/// 正文链的剩余量：与 `needing_body_ids` 同一口径（受预下载天数限制）。
pub fn count_needing_body_since(conn: &Connection, days: i64) -> Result<i64, String> {
    match (days > 0).then(|| now() - days * 86_400_000) {
        Some(cutoff) => conn.query_row(
            "SELECT COUNT(*) FROM message \
             WHERE body_text IS NULL AND body_html IS NULL \
               AND (sent_at IS NULL OR sent_at >= ?)",
            params![cutoff],
            |row| row.get(0),
        ),
        None => conn.query_row(
            "SELECT COUNT(*) FROM message WHERE body_text IS NULL AND body_html IS NULL",
            [],
            |row| row.get(0),
        ),
    }
    .map_err(super::db_err)
}

/// 增量同步后按 UID 反查邮件 id（新邮件自动预取附件用）。归档行不参与。
pub fn ids_by_uids(
    conn: &Connection,
    folder_id: &str,
    uids: &[i64],
) -> Result<Vec<String>, String> {
    if uids.is_empty() {
        return Ok(Vec::new());
    }
    let placeholders = vec!["?"; uids.len()].join(",");
    let sql = format!(
        "SELECT id FROM message WHERE folder_id = ? AND uid IN ({placeholders}) \
         AND archived_at IS NULL ORDER BY uid"
    );
    let mut stmt = conn.prepare(&sql).map_err(super::db_err)?;
    let mut values: Vec<SqlValue> = vec![SqlValue::Text(folder_id.to_string())];
    values.extend(uids.iter().map(|uid| SqlValue::Integer(*uid)));
    let rows = stmt
        .query_map(params_from_iter(values), |row| row.get::<_, String>(0))
        .map_err(super::db_err)?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(super::db_err)
}

/// 这封邮件还没有正文（附件元数据要等正文解析后才存在）。
pub fn lacks_body(conn: &Connection, id: &str) -> Result<bool, String> {
    let missing: i64 = conn
        .query_row(
            "SELECT body_text IS NULL AND body_html IS NULL FROM message WHERE id = ?",
            params![id],
            |row| row.get(0),
        )
        .map_err(super::db_err)?;
    Ok(missing == 1)
}

/// 文件夹里本地已有多少封（回溯进度与「是否已补完」判断）。
pub fn count_in_folder(conn: &Connection, folder_id: &str) -> Result<i64, String> {
    conn.query_row(
        "SELECT COUNT(*) FROM message WHERE folder_id = ?",
        params![folder_id],
        |row| row.get(0),
    )
    .map_err(super::db_err)
}

/// 对账判定「服务器已删除」时批量删本地行（FTS 触发器随 DELETE 生效）。
pub fn delete_messages(conn: &Connection, ids: &[String]) -> Result<(), String> {
    if ids.is_empty() {
        return Ok(());
    }
    let placeholders = ids.iter().map(|_| "?").collect::<Vec<_>>().join(",");
    let sql = format!("DELETE FROM message WHERE id IN ({placeholders})");
    conn.execute(&sql, params_from_iter(ids.iter().cloned().map(SqlValue::Text)))
        .map(|_| ())
        .map_err(super::db_err)
}

pub fn set_read(conn: &Connection, ids: &[String], read: bool) -> Result<(), String> {
    set_flag(conn, ids, "is_read", read)
}

/// 文件夹里当前未读数（「全部标为已读」的返回值，要在改库之前取）。
pub fn count_unread(conn: &Connection, folder_id: &str) -> Result<i64, String> {
    conn.query_row(
        "SELECT COUNT(*) FROM message WHERE folder_id = ? AND is_read = 0",
        params![folder_id],
        |row| row.get(0),
    )
    .map_err(super::db_err)
}

/// 整个文件夹标为已读（服务器侧由调用方先一次性 STORE，本地只做这一句）。
pub fn mark_folder_read(conn: &Connection, folder_id: &str) -> Result<usize, String> {
    conn.execute(
        "UPDATE message SET is_read = 1 WHERE folder_id = ? AND is_read = 0",
        params![folder_id],
    )
    .map_err(super::db_err)
}

/// 本地文件夹之间搬移：改 folder_id 并分配新的负数 UID（一次事务，不联网）。
pub fn move_to_local_folder(
    conn: &Connection,
    ids: &[String],
    target_folder_id: &str,
) -> Result<usize, String> {
    if ids.is_empty() {
        return Ok(0);
    }
    conn.execute_batch("BEGIN").map_err(super::db_err)?;
    let result = (|| -> Result<usize, String> {
        let min: Option<i64> = conn
            .query_row(
                "SELECT MIN(uid) FROM message WHERE folder_id = ?",
                params![target_folder_id],
                |row| row.get(0),
            )
            .map_err(super::db_err)?;
        let mut uid = match min {
            Some(value) if value < 0 => value,
            _ => 0,
        };
        let mut stmt = conn
            .prepare("UPDATE message SET folder_id = ?, uid = ? WHERE id = ?")
            .map_err(super::db_err)?;
        for id in ids {
            uid -= 1;
            stmt.execute(params![target_folder_id, uid, id])
                .map_err(super::db_err)?;
        }
        Ok(ids.len())
    })();
    match result {
        Ok(count) => {
            conn.execute_batch("COMMIT").map_err(super::db_err)?;
            Ok(count)
        }
        Err(error) => {
            let _ = conn.execute_batch("ROLLBACK");
            Err(error)
        }
    }
}

/// 清空一个文件夹的本地行（附件走外键级联删除）。
pub fn clear_folder(conn: &Connection, folder_id: &str) -> Result<(), String> {
    conn.execute("DELETE FROM message WHERE folder_id = ?", params![folder_id])
        .map(|_| ())
        .map_err(super::db_err)
}

/// 单个附件元数据（打开 / 删除 / 定位时需要文件名、mime 与本地路径）。
pub fn attachment(conn: &Connection, id: &str) -> Result<Option<Attachment>, String> {
    let mut stmt = conn
        .prepare("SELECT * FROM attachment WHERE id = ?")
        .map_err(super::db_err)?;
    let mut rows = stmt
        .query_map(params![id], attachment_from_row)
        .map_err(super::db_err)?;
    match rows.next() {
        Some(Ok(item)) => Ok(Some(item)),
        Some(Err(error)) => Err(super::db_err(error)),
        None => Ok(None),
    }
}

/// 一封邮件的全部附件（归档前逐个确认已缓存，顺序与阅读器一致）。
pub fn attachments(conn: &Connection, message_id: &str) -> Result<Vec<Attachment>, String> {
    let mut stmt = conn
        .prepare("SELECT * FROM attachment WHERE message_id = ? ORDER BY filename ASC")
        .map_err(super::db_err)?;
    let rows = stmt
        .query_map(params![message_id], attachment_from_row)
        .map_err(super::db_err)?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(super::db_err)
}

/// 记下已保存到本地磁盘的副本（PRD FR-04.5：不把附件二进制塞进库）。
pub fn set_attachment_path(conn: &Connection, id: &str, path: &str) -> Result<(), String> {
    conn.execute(
        "UPDATE attachment SET local_path = ? WHERE id = ?",
        params![path, id],
    )
    .map(|_| ())
    .map_err(super::db_err)
}

/// 邮件所在文件夹（删除本地副本时判断是否本地账户）。
pub fn locator(conn: &Connection, id: &str) -> Result<Option<(String, i64)>, String> {
    let mut stmt = conn
        .prepare("SELECT folder_id, uid FROM message WHERE id = ?")
        .map_err(super::db_err)?;
    let mut rows = stmt
        .query_map(params![id], |row| Ok((row.get(0)?, row.get(1)?)))
        .map_err(super::db_err)?;
    match rows.next() {
        Some(Ok(item)) => Ok(Some(item)),
        Some(Err(error)) => Err(super::db_err(error)),
        None => Ok(None),
    }
}

/// 附件删除保护：归档邮件的附件是服务器上已经删掉的唯一副本。
pub fn is_archived(conn: &Connection, id: &str) -> Result<bool, String> {
    let value: Option<Option<i64>> = conn
        .query_row(
            "SELECT archived_at FROM message WHERE id = ?",
            params![id],
            |row| row.get(0),
        )
        .optional()
        .map_err(super::db_err)?;
    Ok(matches!(value, Some(Some(_))))
}

/// 附件缓存 LRU 用：这些邮件的附件是唯一副本，绝不能清。
pub fn archived_message_ids(
    conn: &Connection,
    ids: &[String],
) -> Result<std::collections::HashSet<String>, String> {
    if ids.is_empty() {
        return Ok(std::collections::HashSet::new());
    }
    let placeholders = ids.iter().map(|_| "?").collect::<Vec<_>>().join(",");
    let sql = format!(
        "SELECT id FROM message WHERE archived_at IS NOT NULL AND id IN ({placeholders})"
    );
    let mut stmt = conn.prepare(&sql).map_err(super::db_err)?;
    let rows = stmt
        .query_map(params_from_iter(ids.iter().cloned().map(SqlValue::Text)), |row| {
            row.get::<_, String>(0)
        })
        .map_err(super::db_err)?;
    let mut result = std::collections::HashSet::new();
    for row in rows {
        result.insert(row.map_err(super::db_err)?);
    }
    Ok(result)
}

pub fn set_flagged(conn: &Connection, ids: &[String], flagged: bool) -> Result<(), String> {
    set_flag(conn, ids, "is_flagged", flagged)
}

fn set_flag(conn: &Connection, ids: &[String], column: &str, value: bool) -> Result<(), String> {
    if ids.is_empty() {
        return Ok(());
    }
    let placeholders = ids.iter().map(|_| "?").collect::<Vec<_>>().join(",");
    let sql = format!("UPDATE message SET {column} = ? WHERE id IN ({placeholders})");
    let mut values: Vec<SqlValue> = Vec::with_capacity(ids.len() + 1);
    values.push(SqlValue::Integer(if value { 1 } else { 0 }));
    values.extend(ids.iter().cloned().map(SqlValue::Text));
    conn.execute(&sql, params_from_iter(values))
        .map(|_| ())
        .map_err(super::db_err)
}

pub fn unread_counts(conn: &Connection) -> Result<HashMap<String, i64>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT folder_id, COUNT(*) AS unread FROM message WHERE is_read = 0 GROUP BY folder_id",
        )
        .map_err(super::db_err)?;
    let rows = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
        })
        .map_err(super::db_err)?;
    let mut result = HashMap::new();
    for row in rows {
        let (folder, count) = row.map_err(super::db_err)?;
        result.insert(folder, count);
    }
    Ok(result)
}

pub fn folder_usage(conn: &Connection, account_id: &str) -> Result<Vec<FolderUsage>, String> {
    let sql = "SELECT m.folder_id AS folder_id,
              COUNT(*) AS count,
              COALESCE(SUM(
                (CASE
                  WHEN m.body_html IS NOT NULL THEN length(CAST(m.body_html AS BLOB))
                  WHEN m.body_text IS NOT NULL THEN length(CAST(m.body_text AS BLOB))
                  ELSE MAX(0, COALESCE(m.size, 0) - COALESCE(att.bytes, 0))
                END) + COALESCE(att.bytes, 0)
              ), 0) AS bytes
       FROM message m
       JOIN folder f ON f.id = m.folder_id
       LEFT JOIN (
         SELECT message_id, SUM(size) AS bytes
         FROM attachment
         WHERE size IS NOT NULL
         GROUP BY message_id
       ) att ON att.message_id = m.id
       WHERE f.account_id = ?
       GROUP BY m.folder_id";
    let mut stmt = conn.prepare(sql).map_err(super::db_err)?;
    let rows = stmt
        .query_map(params![account_id], |row| {
            Ok(FolderUsage {
                folder_id: row.get(0)?,
                count: row.get(1)?,
                bytes: row.get(2)?,
            })
        })
        .map_err(super::db_err)?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(super::db_err)
}

const SCOPE_COLUMNS: &[(&str, &[&str])] = &[
    (
        "all",
        &[
            "m.from_name",
            "m.from_addr",
            "m.to_json",
            "m.cc_json",
            "m.subject",
            "m.body_text",
        ],
    ),
    ("from", &["m.from_name", "m.from_addr"]),
    ("to", &["m.to_json", "m.cc_json"]),
    ("subject", &["m.subject"]),
    ("body", &["m.body_text"]),
];

struct SearchPlan {
    from: String,
    where_sql: String,
    params: Vec<SqlValue>,
    fts: bool,
}

/// FTS5 查询串按字面量匹配，避免用户输入被当成语法（未闭合引号会直接报错）。
fn to_fts_query(q: &str) -> String {
    format!("\"{}\"", q.replace('"', "\"\""))
}

fn escape_like(value: &str) -> String {
    value.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_")
}

fn build_search_plan(q: &str, opts: &SearchOptions) -> SearchPlan {
    let mut filters: Vec<String> = Vec::new();
    let mut filters_params: Vec<SqlValue> = Vec::new();
    if let Some(folder_id) = &opts.folder_id {
        filters.push("m.folder_id = ?".to_string());
        filters_params.push(SqlValue::Text(folder_id.clone()));
    }
    if let Some(account_id) = &opts.account_id {
        filters.push("f.account_id = ?".to_string());
        filters_params.push(SqlValue::Text(account_id.clone()));
    }

    if let Some(scope) = &opts.scope {
        let columns = SCOPE_COLUMNS
            .iter()
            .find(|(name, _)| name == scope)
            .map(|(_, columns)| *columns)
            .unwrap_or(SCOPE_COLUMNS[0].1);
        let like = format!("%{}%", escape_like(q));
        let clauses = columns
            .iter()
            .map(|column| format!("{column} LIKE ? ESCAPE '\\'"))
            .collect::<Vec<_>>()
            .join(" OR ");
        filters.push(format!("({clauses})"));
        for _ in columns {
            filters_params.push(SqlValue::Text(like.clone()));
        }
        return SearchPlan {
            from: "message m JOIN folder f ON f.id = m.folder_id".to_string(),
            where_sql: filters.join(" AND "),
            params: filters_params,
            fts: false,
        };
    }

    let mut params = vec![SqlValue::Text(to_fts_query(q))];
    params.extend(filters_params);
    let where_sql = if filters.is_empty() {
        "message_fts MATCH ?".to_string()
    } else {
        format!("message_fts MATCH ? AND {}", filters.join(" AND "))
    };
    SearchPlan {
        from: "message_fts JOIN message m ON m.rowid = message_fts.rowid \
               JOIN folder f ON f.id = m.folder_id"
            .to_string(),
        where_sql,
        params,
        fts: true,
    }
}

pub fn search(
    conn: &Connection,
    q: &str,
    opts: &SearchOptions,
) -> Result<Vec<MessageSummary>, String> {
    if q.trim().is_empty() {
        return Ok(Vec::new());
    }
    let limit = opts.limit.unwrap_or(50);
    let plan = build_search_plan(q, opts);
    let order = if plan.fts {
        "rank"
    } else {
        "m.sent_at DESC"
    };
    let sql = format!(
        "SELECT {SUMMARY_COLUMNS} FROM {} WHERE {} ORDER BY {order} LIMIT ?",
        plan.from, plan.where_sql
    );
    let mut values = plan.params;
    values.push(SqlValue::Integer(limit));
    let mut stmt = conn.prepare(&sql).map_err(super::db_err)?;
    let rows = stmt
        .query_map(params_from_iter(values), summary_from_row)
        .map_err(super::db_err)?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(super::db_err)
}

pub fn count_search(conn: &Connection, q: &str, opts: &SearchOptions) -> Result<i64, String> {
    if q.trim().is_empty() {
        return Ok(0);
    }
    let plan = build_search_plan(q, opts);
    let sql = format!(
        "SELECT COUNT(*) AS total FROM {} WHERE {}",
        plan.from, plan.where_sql
    );
    conn.query_row(&sql, params_from_iter(plan.params), |row| row.get::<_, i64>(0))
        .map_err(super::db_err)
}

// ── 归档（M1 只做本地规则与预览，实际搬运在 M3） ──────────────────────────────

const ARCHIVE_MONTH_MS: i64 = 30 * 24 * 60 * 60 * 1000;

fn archive_where(scope: &str) -> String {
    let scope_clause = if scope == "inbox" {
        "f.role = 'inbox'"
    } else {
        "f.role = 'inbox' OR f.role IS NULL"
    };
    format!(
        "f.account_id = ?
         AND m.archived_at IS NULL
         AND m.is_read = 1
         AND m.is_flagged = 0
         AND m.sent_at IS NOT NULL
         AND m.sent_at < ?
         AND ({scope_clause})"
    )
}

/// M3 归档执行用：挑选符合规则的候选邮件。
#[allow(dead_code)]
pub fn archive_candidates(
    conn: &Connection,
    account_id: &str,
    months: i64,
    scope: &str,
    limit: i64,
) -> Result<Vec<(String, String, i64, Option<i64>)>, String> {
    let cutoff = now() - months * ARCHIVE_MONTH_MS;
    let sql = format!(
        "SELECT m.id, m.folder_id, m.uid, m.size FROM message m
         JOIN folder f ON f.id = m.folder_id
         WHERE {}
         ORDER BY m.sent_at ASC, m.rowid ASC
         LIMIT ?",
        archive_where(scope)
    );
    let mut stmt = conn.prepare(&sql).map_err(super::db_err)?;
    let rows = stmt
        .query_map(params![account_id, cutoff, limit], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
        })
        .map_err(super::db_err)?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(super::db_err)
}

/// 归档落位：写 `archived_at`，并把行搬进 MailDesk 本地文件夹（合成负数 UID，一次事务）。
/// 归档行从此不再参与对账删除，附件缓存也被 LRU 保护。
pub fn archive_into_local_folder(
    conn: &Connection,
    id: &str,
    target_folder_id: &str,
    at: i64,
) -> Result<(), String> {
    conn.execute_batch("BEGIN").map_err(super::db_err)?;
    let result = (|| -> Result<(), String> {
        let min: Option<i64> = conn
            .query_row(
                "SELECT MIN(uid) FROM message WHERE folder_id = ? AND id <> ?",
                params![target_folder_id, id],
                |row| row.get(0),
            )
            .map_err(super::db_err)?;
        let uid = match min {
            Some(value) if value < 0 => value - 1,
            _ => -1,
        };
        conn.execute(
            "UPDATE message SET folder_id = ?, uid = ?, archived_at = ? WHERE id = ?",
            params![target_folder_id, uid, at, id],
        )
        .map_err(super::db_err)?;
        Ok(())
    })();
    match result {
        Ok(()) => conn.execute_batch("COMMIT").map_err(super::db_err),
        Err(error) => {
            let _ = conn.execute_batch("ROLLBACK");
            Err(error)
        }
    }
}

pub fn archive_preview(
    conn: &Connection,
    account_id: &str,
    months: i64,
    scope: &str,
) -> Result<Value, String> {
    let cutoff = now() - months * ARCHIVE_MONTH_MS;
    let where_sql = archive_where(scope);
    let mail_sql = format!(
        "SELECT COUNT(*) AS total, COALESCE(SUM(m.size), 0) AS bytes FROM message m
         JOIN folder f ON f.id = m.folder_id WHERE {where_sql}"
    );
    let (total, bytes): (i64, i64) = conn
        .query_row(&mail_sql, params![account_id, cutoff], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })
        .map_err(super::db_err)?;
    let attachment_sql = format!(
        "SELECT COUNT(*) AS total, COALESCE(SUM(a.size), 0) AS bytes
         FROM attachment a
         JOIN message m ON m.id = a.message_id
         JOIN folder f ON f.id = m.folder_id
         WHERE {where_sql} AND a.cached_at IS NULL AND a.local_path IS NULL"
    );
    let (pending_attachments, pending_attachment_bytes): (i64, i64) = conn
        .query_row(&attachment_sql, params![account_id, cutoff], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })
        .map_err(super::db_err)?;
    Ok(serde_json::json!({
        "total": total,
        "bytes": bytes,
        "pendingAttachments": pending_attachments,
        "pendingAttachmentBytes": pending_attachment_bytes
    }))
}

pub fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}
