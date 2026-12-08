use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::security;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub id: String,
    pub email: String,
    pub display_name: Option<String>,
    pub imap_host: String,
    pub imap_port: i64,
    pub security: String,
    pub username: String,
    pub accent: Option<String>,
    pub created_at: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountInput {
    pub email: String,
    #[serde(default)]
    pub display_name: Option<String>,
    pub imap_host: String,
    pub imap_port: i64,
    pub security: String,
    pub username: String,
    pub password: String,
    #[serde(default)]
    pub accent: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountPatch {
    #[serde(default)]
    pub email: Option<String>,
    #[serde(default)]
    pub display_name: Option<String>,
    #[serde(default)]
    pub imap_host: Option<String>,
    #[serde(default)]
    pub imap_port: Option<i64>,
    #[serde(default)]
    pub security: Option<String>,
    #[serde(default)]
    pub username: Option<String>,
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default)]
    pub accent: Option<String>,
}

const COLUMNS: &str =
    "id, email, display_name, imap_host, imap_port, security, username, accent, created_at";

fn from_row(row: &rusqlite::Row) -> rusqlite::Result<Account> {
    Ok(Account {
        id: row.get(0)?,
        email: row.get(1)?,
        display_name: row.get(2)?,
        imap_host: row.get(3)?,
        imap_port: row.get(4)?,
        security: row.get(5)?,
        username: row.get(6)?,
        accent: row.get(7)?,
        created_at: row.get(8)?,
    })
}

/// `kind = 'local'` 是 MailDesk 本地账户（归档目标），不出现在 ☰ / 设置 / 同步引擎里。
pub fn list(conn: &Connection) -> Result<Vec<Account>, String> {
    let mut stmt = conn
        .prepare(&format!(
            "SELECT {COLUMNS} FROM account WHERE kind = 'imap' ORDER BY created_at ASC"
        ))
        .map_err(super::db_err)?;
    let rows = stmt.query_map([], from_row).map_err(super::db_err)?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(super::db_err)
}

pub fn get(conn: &Connection, id: &str) -> Result<Option<Account>, String> {
    let mut stmt = conn
        .prepare(&format!("SELECT {COLUMNS} FROM account WHERE id = ?"))
        .map_err(super::db_err)?;
    let mut rows = stmt.query_map(params![id], from_row).map_err(super::db_err)?;
    match rows.next() {
        Some(Ok(account)) => Ok(Some(account)),
        Some(Err(error)) => Err(super::db_err(error)),
        None => Ok(None),
    }
}

fn validate(input: &AccountInput) -> Result<(), String> {
    if input.email.trim().is_empty() || !input.email.contains('@') {
        return Err("bad-request: 邮箱地址不合法".to_string());
    }
    if input.imap_host.trim().is_empty() {
        return Err("bad-request: 服务器地址不能为空".to_string());
    }
    if input.imap_port < 1 || input.imap_port > 65535 {
        return Err("bad-request: 端口必须在 1–65535 之间".to_string());
    }
    if input.username.trim().is_empty() {
        return Err("bad-request: 用户名不能为空".to_string());
    }
    if input.password.is_empty() {
        return Err("bad-request: 密码不能为空".to_string());
    }
    if !matches!(
        input.security.as_str(),
        "tls" | "starttls" | "tls-insecure" | "starttls-insecure" | "none"
    ) {
        return Err("bad-request: 未知的安全类型".to_string());
    }
    Ok(())
}

pub fn create(conn: &Connection, input: AccountInput) -> Result<Account, String> {
    validate(&input)?;
    let id = Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO account (id, email, display_name, imap_host, imap_port, security, username, accent, created_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        params![
            id,
            input.email.trim(),
            input.display_name.map(|v| v.trim().to_string()).filter(|v| !v.is_empty()),
            input.imap_host.trim(),
            input.imap_port,
            input.security,
            input.username.trim(),
            input.accent.filter(|v| !v.is_empty()),
            now()
        ],
    )
    .map_err(super::db_err)?;
    save_password(conn, &id, &input.password)?;
    get(conn, &id)?.ok_or_else(|| "db: 账户写入后读不到".to_string())
}

pub fn update(conn: &Connection, id: &str, patch: AccountPatch) -> Result<Account, String> {
    let current = get(conn, id)?.ok_or_else(|| "not-found: account".to_string())?;
    let display_name = match patch.display_name {
        Some(value) => {
            let trimmed = value.trim().to_string();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed)
            }
        }
        None => current.display_name.clone(),
    };
    let accent = match patch.accent {
        Some(value) if value.is_empty() => None,
        Some(value) => Some(value),
        None => current.accent.clone(),
    };
    conn.execute(
        "UPDATE account SET email = ?, display_name = ?, imap_host = ?, imap_port = ?, \
         security = ?, username = ?, accent = ? WHERE id = ?",
        params![
            patch.email.unwrap_or(current.email),
            display_name,
            patch.imap_host.unwrap_or(current.imap_host),
            patch.imap_port.unwrap_or(current.imap_port),
            patch.security.unwrap_or(current.security),
            patch.username.unwrap_or(current.username),
            accent,
            id
        ],
    )
    .map_err(super::db_err)?;
    if let Some(password) = patch.password {
        if !password.is_empty() {
            save_password(conn, id, &password)?;
        }
    }
    get(conn, id)?.ok_or_else(|| "not-found: account".to_string())
}

pub fn remove(conn: &Connection, id: &str) -> Result<(), String> {
    conn.execute("DELETE FROM account WHERE id = ?", params![id])
        .map(|_| ())
        .map_err(super::db_err)
}

pub fn save_password(conn: &Connection, account_id: &str, password: &str) -> Result<(), String> {
    let sealed = security::seal(password);
    conn.execute(
        "INSERT INTO credential (account_id, scheme, secret, updated_at) VALUES (?, ?, ?, ?) \
         ON CONFLICT(account_id) DO UPDATE SET scheme = excluded.scheme, \
         secret = excluded.secret, updated_at = excluded.updated_at",
        params![account_id, sealed.scheme, sealed.secret, now()],
    )
    .map(|_| ())
    .map_err(super::db_err)
}

/// 同步层（M3）取密码用；M1 先保证老库里的密文能解开。
#[allow(dead_code)]
pub fn read_password(conn: &Connection, account_id: &str) -> Option<String> {
    let row = conn
        .query_row(
            "SELECT scheme, secret FROM credential WHERE account_id = ?",
            params![account_id],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, Vec<u8>>(1)?)),
        )
        .ok()?;
    security::open(&row.0, &row.1)
}

fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}
