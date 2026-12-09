use std::collections::HashMap;
use std::sync::Mutex;

use tauri::{AppHandle, Manager};

use crate::db::{self, accounts};
use crate::sync::connection;

type ImapSession = imap::Session<native_tls::TlsStream<std::net::TcpStream>>;

/// 附件下载专用连接池：与同步 / 正文的连接分开，下载大附件时不阻塞收信。
/// 同一账户复用一条连接——逐附件重新登录会被 QQ 限流（批量预取时尤为明显）。
#[derive(Default)]
pub struct DownloadSessions(pub Mutex<HashMap<String, ImapSession>>);

pub fn with_session<T>(
    app: &AppHandle,
    account_id: &str,
    f: impl FnOnce(&mut ImapSession) -> Result<T, String>,
) -> Result<T, String> {
    let state = app.state::<DownloadSessions>();
    let mut guard = state
        .0
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if !guard.contains_key(account_id) {
        let account = db::with_db(app, |conn| accounts::get(conn, account_id))?
            .ok_or_else(|| "not-found: account".to_string())?;
        let password = db::with_db(app, |conn| Ok(accounts::read_password(conn, &account.id)))?
            .ok_or_else(|| "auth: 无法读取该账户的密码，请在设置里重新填写一次".to_string())?;
        let target = connection::target_from(&account);
        let session = connection::open(&target, &password)?;
        crate::log::info(format!("[attach] {} 建立下载连接", account.email));
        guard.insert(account_id.to_string(), session);
    }
    let session = guard.get_mut(account_id).expect("会话刚建立");
    match f(session) {
        Ok(value) => Ok(value),
        Err(error) => {
            // 出错后连接可能已错位：丢弃，下一次自动重连
            guard.remove(account_id);
            Err(error)
        }
    }
}

/// 主动丢弃下载连接（重连 / 账户参数变更后调用）。
pub fn drop_session(app: &AppHandle, account_id: &str) {
    let state = app.state::<DownloadSessions>();
    let mut guard = state
        .0
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(mut session) = guard.remove(account_id) {
        let _ = session.logout();
        crate::log::info(format!("[attach] {account_id} 下载连接主动断开"));
    }
}
