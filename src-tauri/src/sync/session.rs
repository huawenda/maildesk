use std::collections::HashMap;
use std::sync::Mutex;

use tauri::{AppHandle, Manager};

use crate::db::{self, accounts};
use crate::sync::connection;

type ImapSession = imap::Session<native_tls::TlsStream<std::net::TcpStream>>;

/// 每个账户一条常驻连接：轮询、正文补齐、回溯、对账、标记推送共用。
/// 之前每个动作都 `LOGIN` 一次，QQ 对登录频率敏感，既慢又会被限流。
#[derive(Default)]
pub struct Sessions(pub Mutex<HashMap<String, ImapSession>>);

pub fn with_session<T>(
    app: &AppHandle,
    account_id: &str,
    f: impl FnOnce(&mut ImapSession) -> Result<T, String>,
) -> Result<T, String> {
    let state = app.state::<Sessions>();
    // 锁中毒不能把整个同步永久打死：取回内部值继续用，坏连接会在下面按错误丢弃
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
        crate::log::info(format!("[session] {} 建立新连接", account.email));
        guard.insert(account_id.to_string(), session);
    }
    let session = guard.get_mut(account_id).expect("会话刚建立");
    match f(session) {
        Ok(value) => Ok(value),
        Err(error) => {
            // 出错后 IMAP 状态可能已错位：丢弃连接，下一次调用自动重连
            guard.remove(account_id);
            Err(error)
        }
    }
}

/// 主动丢弃某账户的常驻连接（「重连」按钮 / 账户参数变更后调用），下一次操作自动重新登录。
/// 连接池的互斥锁保证调用时没有别的线程正在用这条连接。
pub fn drop_session(app: &AppHandle, account_id: &str) {
    let state = app.state::<Sessions>();
    let mut guard = state
        .0
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(mut session) = guard.remove(account_id) {
        let _ = session.logout();
        crate::log::info(format!("[session] {account_id} 主动断开"));
    }
}
