use rusqlite::types::Value as SqlValue;
use rusqlite::{params, params_from_iter, Connection, Row};
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentListQuery {
    #[serde(default)]
    pub q: Option<String>,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub account_id: Option<String>,
    #[serde(default)]
    pub folder_id: Option<String>,
    pub offset: i64,
    pub limit: i64,
    #[serde(default)]
    pub sort: Option<String>,
    #[serde(default)]
    pub direction: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentListItem {
    pub id: String,
    pub message_id: String,
    pub filename: Option<String>,
    pub mime: Option<String>,
    pub size: Option<i64>,
    pub subject: Option<String>,
    pub from_name: Option<String>,
    pub from_addr: Option<String>,
    pub sent_at: Option<i64>,
    pub folder_id: String,
    pub folder_name: String,
    pub folder_role: Option<String>,
    pub account_id: String,
    pub account_email: String,
    pub cached_at: Option<i64>,
    pub local_path: Option<String>,
    pub removable: bool,
}

const COLUMNS: &str = "a.id, a.message_id, a.filename, a.mime, a.size, a.local_path, a.cached_at, \
  m.subject, m.from_name, m.from_addr, m.sent_at, \
  f.id AS folder_id, f.name AS folder_name, f.role AS folder_role, \
  acc.id AS account_id, acc.email AS account_email, \
  CASE WHEN f.local = 0 AND m.archived_at IS NULL THEN 1 ELSE 0 END AS removable";

const JOINS: &str = "FROM attachment a
  JOIN message m ON m.id = a.message_id
  JOIN folder f ON f.id = m.folder_id
  JOIN account acc ON acc.id = f.account_id";

fn from_row(row: &Row) -> rusqlite::Result<AttachmentListItem> {
    Ok(AttachmentListItem {
        id: row.get(0)?,
        message_id: row.get(1)?,
        filename: row.get(2)?,
        mime: row.get(3)?,
        size: row.get(4)?,
        local_path: row.get(5)?,
        cached_at: row.get(6)?,
        subject: row.get(7)?,
        from_name: row.get(8)?,
        from_addr: row.get(9)?,
        sent_at: row.get(10)?,
        folder_id: row.get(11)?,
        folder_name: row.get(12)?,
        folder_role: row.get(13)?,
        account_id: row.get(14)?,
        account_email: row.get(15)?,
        removable: row.get::<_, i64>(16)? == 1,
    })
}

/// LIKE 的 % _ \ 要转义，附件名里的「50%」不能当通配符。
fn escape_like(value: &str) -> String {
    value.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_")
}

fn build_where(query: &AttachmentListQuery) -> (String, Vec<SqlValue>) {
    let mut filters = vec!["f.enabled = 1".to_string()];
    let mut params: Vec<SqlValue> = Vec::new();

    if let Some(q) = query.q.as_deref().map(str::trim).filter(|q| !q.is_empty()) {
        let like = format!("%{}%", escape_like(q));
        filters.push(
            "(a.filename LIKE ? ESCAPE '\\' OR m.subject LIKE ? ESCAPE '\\' \
             OR m.from_name LIKE ? ESCAPE '\\' OR m.from_addr LIKE ? ESCAPE '\\')"
                .to_string(),
        );
        for _ in 0..4 {
            params.push(SqlValue::Text(like.clone()));
        }
    }

    match query.status.as_deref() {
        Some("downloaded") => filters.push("(a.cached_at IS NOT NULL OR a.local_path IS NOT NULL)".to_string()),
        Some("missing") => filters.push("a.cached_at IS NULL AND a.local_path IS NULL".to_string()),
        _ => {}
    }

    if let Some(account_id) = &query.account_id {
        filters.push("acc.id = ?".to_string());
        params.push(SqlValue::Text(account_id.clone()));
    }
    if let Some(folder_id) = &query.folder_id {
        filters.push("f.id = ?".to_string());
        params.push(SqlValue::Text(folder_id.clone()));
    }

    (filters.join(" AND "), params)
}

pub fn list(
    conn: &Connection,
    query: &AttachmentListQuery,
    active_ids: Option<&[String]>,
) -> Result<(Vec<AttachmentListItem>, i64), String> {
    // 「下载中」不落库：id 集合由下载管理器提供，这里只负责按 id 查行（其余筛选项照常生效）
    let (mut where_sql, mut params) = build_where(query);
    if query.status.as_deref() == Some("downloading") {
        let ids = active_ids.unwrap_or(&[]);
        if ids.is_empty() {
            return Ok((Vec::new(), 0));
        }
        let placeholders = vec!["?"; ids.len()].join(", ");
        where_sql.push_str(&format!(" AND a.id IN ({placeholders})"));
        params.extend(ids.iter().map(|id| SqlValue::Text(id.clone())));
    }
    let total: i64 = conn
        .query_row(
            &format!("SELECT COUNT(*) AS n {JOINS} WHERE {where_sql}"),
            params_from_iter(params.clone()),
            |row| row.get(0),
        )
        .map_err(super::db_err)?;

    let sort = match query.sort.as_deref() {
        Some("size") => "COALESCE(a.size, 0)",
        Some("name") => "LOWER(COALESCE(a.filename, ''))",
        _ => "COALESCE(m.sent_at, 0)",
    };
    let default_direction = if query.sort.as_deref() == Some("name") {
        "ASC"
    } else {
        "DESC"
    };
    let direction = match query.direction.as_deref() {
        Some("asc") => "ASC",
        Some("desc") => "DESC",
        _ => default_direction,
    };
    let sql = format!(
        "SELECT {COLUMNS} {JOINS} WHERE {where_sql} ORDER BY {sort} {direction}, a.id ASC LIMIT ? OFFSET ?"
    );
    let mut values = params;
    values.push(SqlValue::Integer(query.limit));
    values.push(SqlValue::Integer(query.offset));
    let mut stmt = conn.prepare(&sql).map_err(super::db_err)?;
    let rows = stmt
        .query_map(params_from_iter(values), from_row)
        .map_err(super::db_err)?;
    let items = rows
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(super::db_err)?;
    Ok((items, total))
}

/// 下载成功（缓存落盘）后记标记；缓存命中时也补写一次。
pub fn set_cached(conn: &Connection, id: &str, at: i64) -> Result<(), String> {
    conn.execute(
        "UPDATE attachment SET cached_at = ? WHERE id = ?",
        params![at, id],
    )
    .map(|_| ())
    .map_err(super::db_err)
}

/// LRU 清缓存 / 懒校验发现文件不在时清标记。
pub fn clear_cached(conn: &Connection, ids: &[String]) -> Result<(), String> {
    for id in ids {
        conn.execute(
            "UPDATE attachment SET cached_at = NULL WHERE id = ?",
            params![id],
        )
        .map_err(super::db_err)?;
    }
    Ok(())
}

/// 删除本地副本后清标记：缓存与用户另存路径一起清，列表回到「未下载」。
pub fn clear_local_state(conn: &Connection, id: &str) -> Result<(), String> {
    conn.execute(
        "UPDATE attachment SET cached_at = NULL, local_path = NULL WHERE id = ?",
        params![id],
    )
    .map(|_| ())
    .map_err(super::db_err)
}

pub struct CacheFlagRow {
    pub id: String,
    pub message_id: String,
    pub filename: Option<String>,
}

/// 迁移 v11 之前就存在的缓存文件没有标记：启动时补扫一次。
pub fn without_cache_flag(conn: &Connection) -> Result<Vec<CacheFlagRow>, String> {
    let mut stmt = conn
        .prepare("SELECT id, message_id, filename FROM attachment WHERE cached_at IS NULL")
        .map_err(super::db_err)?;
    let rows = stmt
        .query_map([], |row| {
            Ok(CacheFlagRow {
                id: row.get(0)?,
                message_id: row.get(1)?,
                filename: row.get(2)?,
            })
        })
        .map_err(super::db_err)?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(super::db_err)
}

pub fn is_cache_backfilled(conn: &Connection) -> bool {
    conn.query_row(
        "SELECT value FROM setting WHERE key = 'attachmentCacheV1'",
        [],
        |row| row.get::<_, String>(0),
    )
    .is_ok()
}

pub fn mark_cache_backfilled(conn: &Connection) -> Result<(), String> {
    conn.execute(
        "INSERT INTO setting (key, value) VALUES ('attachmentCacheV1', 'true') \
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [],
    )
    .map(|_| ())
    .map_err(super::db_err)
}
