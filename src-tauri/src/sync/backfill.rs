use std::time::Duration;

use serde_json::json;
use tauri::AppHandle;

use crate::db::{self, accounts, folders, messages};
use crate::sync::connection;

/// 每批回溯的封数：只取头部，一个 IMAP 往返铺 500 封。
const BACKFILL_BATCH: i64 = 500;
/// 有进展时的批次间隔：回溯单独登录，间隔留大一点，别和轮询 / 手动同步抢服务端限流。
const ACTIVE_INTERVAL: Duration = Duration::from_millis(1500);
/// 全部翻完后多久再检查一次（新文件夹 / UIDVALIDITY 重置后会重新产生任务）。
const IDLE_INTERVAL: Duration = Duration::from_secs(60);

/// 后台历史回溯：首屏窗口之外的旧邮件由这里按 `backfill_uid` 游标往前补。
/// 每轮只处理一个文件夹的一批，多账户 / 多文件夹轮流推进，不占手动同步队列。
pub fn spawn(app: AppHandle) {
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(8));
        loop {
            let progressed = match run_round(&app) {
                Ok(value) => value,
                Err(error) => {
                    #[cfg(debug_assertions)]
                    eprintln!("[backfill] 本轮失败：{error}");
                    false
                }
            };
            std::thread::sleep(if progressed {
                ACTIVE_INTERVAL
            } else {
                IDLE_INTERVAL
            });
        }
    });
}

fn run_round(app: &AppHandle) -> Result<bool, String> {
    if crate::sync::watcher::busy(app) {
        return Ok(false);
    }
    for account in db::with_db(app, |conn| accounts::list(conn))? {
        let rows = db::with_db(app, |conn| folders::list(conn, Some(&account.id)))?;
        for folder in rows
            .into_iter()
            .filter(|folder| folder.enabled && !folder.local)
        {
            if backfill_batch(app, &folder)? {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

/// 拉一批更早的头部，返回是否真的推进了（false = 这个文件夹已经到底/没得补）。
fn backfill_batch(app: &AppHandle, folder: &folders::Folder) -> Result<bool, String> {
    // 游标 0 = 已到底；NULL = 还没开始，用本地最小 UID 推起点
    let cursor = match folder.backfill_uid {
        Some(0) => return Ok(false),
        Some(value) => value,
        None => match db::with_db(app, |conn| messages::oldest_uid(conn, &folder.id))? {
            Some(oldest) if oldest > 1 => oldest - 1,
            Some(_) | None => {
                db::with_db(app, |conn| folders::set_backfill_uid(conn, &folder.id, Some(0)))?;
                return Ok(false);
            }
        },
    };

    let Some(account) = db::with_db(app, |conn| accounts::get(conn, &folder.account_id))? else {
        return Ok(false);
    };
    let Some(password) =
        db::with_db(app, |conn| Ok(accounts::read_password(conn, &account.id)))?
    else {
        return Ok(false);
    };
    let target = connection::target_from(&account);
    let mut session = connection::open(&target, &password)?;
    let mailbox = match connection::select_folder(&mut session, &folder.path) {
        Ok(mailbox) => mailbox,
        Err(_) => {
            let _ = session.logout();
            return Ok(false);
        }
    };
    let uid_validity = mailbox.uid_validity.map(|value| value as i64);
    // UID 体系变了：交给常规同步清空重拉，回溯先让路
    if folder.uid_validity.is_some() && uid_validity != folder.uid_validity {
        let _ = session.logout();
        return Ok(false);
    }
    let server_total = mailbox.exists as i64;
    let local_total = db::with_db(app, |conn| messages::count_in_folder(conn, &folder.id))?;
    if server_total > 0 && local_total >= server_total {
        let _ = session.logout();
        db::with_db(app, |conn| folders::set_backfill_uid(conn, &folder.id, Some(0)))?;
        emit(app, folder, local_total, server_total, true);
        return Ok(true);
    }

    let to = cursor;
    let from = (to - BACKFILL_BATCH + 1).max(1);
    let range = format!("{from}:{to}");
    let fetches = session
        .uid_fetch(&range, "(UID FLAGS INTERNALDATE ENVELOPE RFC822.SIZE)")
        .map_err(connection::map_imap_error)?;
    let mut items = Vec::new();
    for fetch in fetches.iter() {
        let Some(uid) = fetch.uid else {
            continue;
        };
        let uid = uid as i64;
        if uid < from || uid > to {
            continue;
        }
        items.push(crate::sync::fetch::to_incoming(fetch));
    }
    let _ = session.logout();

    if !items.is_empty() {
        db::with_db(app, |conn| messages::save_incoming(conn, &folder.id, &items))?;
    }
    // 不管这批有没有命中（UID 空洞），游标都要往前推，否则会卡死在同一段
    db::with_db(app, |conn| folders::set_backfill_uid(conn, &folder.id, Some(from - 1)))?;
    let done = db::with_db(app, |conn| messages::count_in_folder(conn, &folder.id))?;
    let finished = from <= 1 || (server_total > 0 && done >= server_total);
    emit(app, folder, done, server_total.max(done), finished);
    Ok(true)
}

fn emit(app: &AppHandle, folder: &folders::Folder, done: i64, total: i64, finished: bool) {
    crate::bridge::emit(
        app,
        "sync:event",
        &json!({
            "type": "backfill",
            "folderId": folder.id,
            "folder": folder.path,
            "done": done,
            "total": total,
            "finished": finished
        }),
    );
}
