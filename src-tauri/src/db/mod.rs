pub mod accounts;
pub mod archive;
pub mod attachments;
pub mod folders;
pub mod messages;
pub mod schema;
pub mod settings;

use std::sync::Mutex;

use rusqlite::Connection;
use tauri::{AppHandle, Manager};

/// 全局数据库句柄。`rusqlite::Connection` 不是 Sync，用 Mutex 串行化；
/// 读多写少的桌面单窗口场景下争用可以忽略（与 Electron 侧 node:sqlite 的同步 API 等价）。
pub struct Db(pub Mutex<Connection>);

pub fn open() -> Result<Db, String> {
    let dir = crate::env::app_data_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("db: 创建数据目录失败：{e}"))?;
    let conn =
        Connection::open(crate::env::db_path()).map_err(|e| format!("db: 打开数据库失败：{e}"))?;
    conn.execute_batch(
        "PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;",
    )
    .map_err(|e| format!("db: 初始化数据库失败：{e}"))?;
    migrate(&conn).map_err(|e| format!("db: 迁移失败：{e}"))?;
    Ok(Db(Mutex::new(conn)))
}

/// 与 `src/main/db/index.ts` 的 migrate 等价：逐条执行、每条一个事务、成功后推进 user_version。
fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    let mut version: usize = conn.query_row("PRAGMA user_version", [], |row| row.get::<_, i64>(0))?
        as usize;
    while version < schema::MIGRATIONS.len() {
        conn.execute_batch("BEGIN")?;
        let step = conn
            .execute_batch(schema::MIGRATIONS[version])
            .and_then(|_| conn.execute_batch(&format!("PRAGMA user_version = {}", version + 1)));
        match step {
            Ok(()) => {
                conn.execute_batch("COMMIT")?;
                version += 1;
            }
            Err(error) => {
                let _ = conn.execute_batch("ROLLBACK");
                return Err(error);
            }
        }
    }
    Ok(())
}

/// 所有命令都从这里拿连接，锁中毒统一报 `db:`。
pub fn with_db<T>(
    app: &AppHandle,
    f: impl FnOnce(&Connection) -> Result<T, String>,
) -> Result<T, String> {
    let db = app.state::<Db>();
    let conn = db.0.lock().map_err(|_| "db: 数据库锁已损坏".to_string())?;
    f(&conn)
}

/// rusqlite 错误统一带 `db:` 前缀，前端能识别成「本地数据库」而不是网络错误。
pub fn db_err(error: rusqlite::Error) -> String {
    format!("db: {error}")
}
