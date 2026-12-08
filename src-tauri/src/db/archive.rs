use rusqlite::Connection;
use serde_json::{json, Map, Value};

use super::settings;

/// 与 `src/shared/types.ts` 的 `ARCHIVE_DEFAULTS` 一致：默认关闭，用户显式启用后才会删服务器副本。
fn defaults() -> Value {
    json!({
        "enabled": false,
        "months": 6,
        "scope": "all",
        "batchSize": 100,
        "lastRunAt": null,
        "lastResult": null
    })
}

fn clamp_int(value: Option<&Value>, min: i64, max: i64, fallback: i64) -> i64 {
    let Some(raw) = value.and_then(Value::as_f64) else {
        return fallback;
    };
    if !raw.is_finite() {
        return fallback;
    }
    (raw.round() as i64).clamp(min, max)
}

pub fn normalize(value: &Value) -> Value {
    let empty = Map::new();
    let raw = value.as_object().unwrap_or(&empty);
    let month = raw.get("months");
    let scope = if raw.get("scope").and_then(Value::as_str) == Some("inbox") {
        "inbox"
    } else {
        "all"
    };
    let last_run_at = raw
        .get("lastRunAt")
        .filter(|value| value.is_number())
        .cloned()
        .unwrap_or(Value::Null);
    let last_result = match raw.get("lastResult") {
        Some(Value::Object(result)) => {
            let num = |key: &str| {
                result
                    .get(key)
                    .and_then(Value::as_f64)
                    .map(|value| value as i64)
                    .unwrap_or(0)
            };
            json!({
                "at": num("at"),
                "archived": num("archived"),
                "skipped": num("skipped"),
                "failed": num("failed")
            })
        }
        _ => Value::Null,
    };
    json!({
        "enabled": raw.get("enabled").and_then(Value::as_bool).unwrap_or(false),
        "months": clamp_int(month, 1, 120, 6),
        "scope": scope,
        "batchSize": clamp_int(raw.get("batchSize"), 10, 500, 100),
        "lastRunAt": last_run_at,
        "lastResult": last_result
    })
}

fn key_of(account_id: &str) -> String {
    format!("archive:{account_id}")
}

pub fn get_rule(conn: &Connection, account_id: &str) -> Value {
    let Some(text) = settings::get_raw(conn, &key_of(account_id)) else {
        return defaults();
    };
    match serde_json::from_str::<Value>(&text) {
        Ok(value) => normalize(&value),
        Err(_) => defaults(),
    }
}

/// 保存规则时保留上次运行结果：UI 只改开关/月数/范围，不该把「上次归档了多少」清空。
pub fn save_rule(conn: &Connection, account_id: &str, patch: &Value) -> Result<Value, String> {
    let current = get_rule(conn, account_id);
    let mut merged = current.as_object().cloned().unwrap_or_default();
    if let Some(patch_map) = patch.as_object() {
        for (key, value) in patch_map {
            merged.insert(key.clone(), value.clone());
        }
    }
    let next = normalize(&Value::Object(merged));
    settings::put_raw(conn, &key_of(account_id), &next.to_string())?;
    Ok(next)
}
