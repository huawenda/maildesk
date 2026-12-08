use std::collections::HashSet;
use std::time::Duration;

use tauri::AppHandle;

use crate::db::{self, accounts, folders};
use crate::sync::connection;

/// RFC 2177 建议每 29 分钟重发一次 IDLE，避免被服务端按不活跃断开。
const IDLE_TIMEOUT: Duration = Duration::from_secs(29 * 60);
/// 会话断开后的重连间隔。
const RECONNECT_DELAY: Duration = Duration::from_secs(15);
/// 收件箱有变化后等一下再同步，避开服务器连发多条通知的瞬间。
const SYNC_DEBOUNCE: Duration = Duration::from_millis(800);

/// 每个账户一条独立 IDLE 连接监听收件箱；QQ 不主动推（靠 60 s 轮询兜底），
/// 标准 IMAP（公司账户）能借此把新邮件延迟从 60 s 缩到秒级。
pub fn spawn(app: AppHandle) {
    std::thread::spawn(move || {
        let mut started: HashSet<String> = HashSet::new();
        loop {
            if let Ok(list) = db::with_db(&app, |conn| accounts::list(conn)) {
                for account in list {
                    if started.insert(account.id.clone()) {
                        let handle = app.clone();
                        let account_id = account.id.clone();
                        std::thread::spawn(move || watch(&handle, &account_id));
                    }
                }
            }
            // 新账户 / 被删账户不需要立刻感知，五分钟检查一次即可
            std::thread::sleep(Duration::from_secs(300));
        }
    });
}

fn watch(app: &AppHandle, account_id: &str) {
    loop {
        if let Err(error) = idle_once(app, account_id) {
            crate::log::warn(format!("[idle] {account_id} 会话结束：{error}"));
        }
        std::thread::sleep(RECONNECT_DELAY);
    }
}

fn idle_once(app: &AppHandle, account_id: &str) -> Result<(), String> {
    let account = db::with_db(app, |conn| accounts::get(conn, account_id))?
        .ok_or_else(|| "not-found: account".to_string())?;
    let password = db::with_db(app, |conn| Ok(accounts::read_password(conn, &account.id)))?
        .ok_or_else(|| "auth: 无法读取该账户的密码".to_string())?;
    let inbox = db::with_db(app, |conn| folders::list(conn, Some(account_id)))?
        .into_iter()
        .find(|folder| {
            folder.enabled && !folder.local && folder.role.as_deref() == Some("inbox")
        })
        .ok_or_else(|| "not-found: inbox".to_string())?;

    let target = connection::target_from(&account);
    let mut session = connection::open(&target, &password)?;
    connection::select_folder(&mut session, &inbox.path)?;
    #[cfg(debug_assertions)]
    eprintln!("[idle] 开始监听 {} 的收件箱", account.email);

    // 通知触发同步的最小间隔：QQ 会频繁补发 EXISTS，不限流会变成十几秒一轮的连接风暴
    let mut last_trigger = std::time::Instant::now() - Duration::from_secs(120);
    loop {
        let outcome = {
            let mut handle = session.idle().map_err(connection::map_imap_error)?;
            handle.set_keepalive(IDLE_TIMEOUT);
            // 超时后 handle 会被丢弃（内部发 DONE），下一轮重新进入 IDLE
            handle.wait_with_timeout(IDLE_TIMEOUT)
        };
        match outcome {
            Ok(imap::extensions::idle::WaitOutcome::MailboxChanged) => {
                if last_trigger.elapsed() >= Duration::from_secs(60) {
                    last_trigger = std::time::Instant::now();
                    #[cfg(debug_assertions)]
                    eprintln!("[idle] 收件箱有变化：{}", account.email);
                    std::thread::sleep(SYNC_DEBOUNCE);
                    if !crate::sync::watcher::busy(app) {
                        let _ = crate::sync::fetch::sync_inbox(app);
                    }
                }
                // 冷却期内只重新进入 IDLE，不重复同步
            }
            Ok(imap::extensions::idle::WaitOutcome::TimedOut) => {
                // 正常保活，重新进入 IDLE
            }
            Err(error) => {
                let _ = session.logout();
                return Err(connection::map_imap_error(error));
            }
        }
    }
}
