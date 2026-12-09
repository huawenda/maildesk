use rusqlite::{params, Connection};
use serde_json::Value;

/// 与 `src/main/db/settings.ts` 的 `DEFAULT_SETTINGS` 逐项对应。
pub fn default_settings() -> Value {
    serde_json::json!({
        "density": "standard",
        "sidebarCollapsed": false,
        "fontSize": 14,
        "pageSize": 200,
        "remoteImages": true,
        "autoRead": true,
        "theme": "default",
        "darkHtmlBody": false,
        "standardThreeLines": false,
        "groupHeadersNonCompact": true,
        "stickyGroupHeaders": true,
        "showTimeNonCompact": true,
        "folderCountModes": {},
        "closeToTray": false,
        "windowRoundedCorners": true,
        "fitWidth": false,
        "attachmentPrefetch": true,
        "attachmentPrefetchMaxMb": 0,
        "bodyConcurrency": 5,
        "bodyPrefetchDays": 0
    })
}

/// 首屏每箱拉多少封（设置 → 同步）：收件箱用它，其他文件夹固定 200。
pub fn page_size(conn: &Connection) -> i64 {
    let value = get_raw(conn, "pageSize")
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|value| value.as_i64())
        .unwrap_or(200);
    value.clamp(20, 1000)
}

/// 正文预下载范围（天）；0 = 全部，更早的邮件点开时再取。
pub fn body_prefetch_days(conn: &Connection) -> i64 {
    let value = get_raw(conn, "bodyPrefetchDays")
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|value| value.as_i64())
        .unwrap_or(0);
    value.clamp(0, 3650)
}

/// 正文链最多几条连接（1–6，默认 5）；服务端限制会话时调低。
pub fn body_concurrency(conn: &Connection) -> i64 {
    let value = get_raw(conn, "bodyConcurrency")
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|value| value.as_i64())
        .unwrap_or(5);
    value.clamp(1, 6)
}

pub fn get_settings(conn: &Connection) -> Result<Value, String> {
    let mut merged = default_settings();
    let base = merged
        .as_object_mut()
        .ok_or_else(|| "db: 默认设置结构异常".to_string())?;
    let mut stmt = conn
        .prepare("SELECT key, value FROM setting")
        .map_err(super::db_err)?;
    let rows = stmt
        .query_map([], |row| {
            let key: String = row.get(0)?;
            let value: String = row.get(1)?;
            Ok((key, value))
        })
        .map_err(super::db_err)?;
    for row in rows {
        let (key, value) = row.map_err(super::db_err)?;
        // 坏值直接忽略，回落到默认（与 TS 侧一致）
        if let Ok(parsed) = serde_json::from_str::<Value>(&value) {
            base.insert(key, parsed);
        }
    }
    Ok(merged)
}

pub fn set_settings(conn: &Connection, patch: &Value) -> Result<Value, String> {
    let Some(map) = patch.as_object() else {
        return Err("bad-request: 设置补丁必须是对象".to_string());
    };
    let mut stmt = conn
        .prepare(
            "INSERT INTO setting (key, value) VALUES (?, ?) \
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        )
        .map_err(super::db_err)?;
    for (key, value) in map {
        // undefined 在 JSON 里不存在；null 视为缺省不写，只接受明确值
        if value.is_null() {
            continue;
        }
        stmt.execute(params![key, value.to_string()])
            .map_err(super::db_err)?;
    }
    drop(stmt);
    get_settings(conn)
}

/// 读取原始字符串值（archive 规则这类存 JSON 的 key 用）。
pub fn get_raw(conn: &Connection, key: &str) -> Option<String> {
    conn.query_row("SELECT value FROM setting WHERE key = ?", params![key], |row| {
        row.get::<_, String>(0)
    })
    .ok()
}

pub fn put_raw(conn: &Connection, key: &str, value: &str) -> Result<(), String> {
    conn.execute(
        "INSERT INTO setting (key, value) VALUES (?, ?) \
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, value],
    )
    .map(|_| ())
    .map_err(super::db_err)
}
