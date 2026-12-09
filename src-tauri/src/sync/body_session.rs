use std::collections::HashMap;
use std::sync::Mutex;

use tauri::{AppHandle, Manager};

use crate::db::{self, accounts};
use crate::sync::connection;

type ImapSession = imap::Session<native_tls::TlsStream<std::net::TcpStream>>;

/// 正文链的并发连接池：主连接之外最多再开 `bodyConcurrency - 1` 条，
/// 键是 `(account_id, worker_index)`。服务端限制会话时把设置调低即可。
#[derive(Default)]
pub struct BodySessions(pub Mutex<HashMap<(String, usize), ImapSession>>);

pub fn with_session<T>(
    app: &AppHandle,
    account_id: &str,
    worker: usize,
    f: impl FnOnce(&mut ImapSession) -> Result<T, String>,
) -> Result<T, String> {
    let state = app.state::<BodySessions>();
    let key = (account_id.to_string(), worker);
    let mut guard = state
        .0
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if !guard.contains_key(&key) {
        let account = db::with_db(app, |conn| accounts::get(conn, account_id))?
            .ok_or_else(|| "not-found: account".to_string())?;
        let password = db::with_db(app, |conn| Ok(accounts::read_password(conn, &account.id)))?
            .ok_or_else(|| "auth: 无法读取该账户的密码，请在设置里重新填写一次".to_string())?;
        let target = connection::target_from(&account);
        let session = connection::open(&target, &password)?;
        crate::log::info(format!(
            "[body] {} 建立正文连接 #{}",
            account.email, worker
        ));
        guard.insert(key.clone(), session);
    }
    let session = guard.get_mut(&key).expect("会话刚建立");
    match f(session) {
        Ok(value) => Ok(value),
        Err(error) => {
            guard.remove(&key);
            Err(error)
        }
    }
}

/// 丢弃某账户的全部正文连接（重连 / 账户参数变更 / 删除账户时调用）。
pub fn drop_sessions(app: &AppHandle, account_id: &str) {
    let state = app.state::<BodySessions>();
    let mut guard = state
        .0
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let keys: Vec<(String, usize)> = guard
        .keys()
        .filter(|(id, _)| id == account_id)
        .cloned()
        .collect();
    for key in keys {
        if let Some(mut session) = guard.remove(&key) {
            let _ = session.logout();
        }
    }
}
