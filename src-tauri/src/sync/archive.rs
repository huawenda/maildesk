use serde_json::{json, Value};
use tauri::AppHandle;

use crate::db::{self, accounts, archive as rules, folders, messages};
use crate::sync::{attachment, body, connection};

/// 归档后的落位：MailDesk 本地收件箱（schema v13 固定 id）。
const LOCAL_INBOX_ID: &str = "local-inbox";
/// 两次自动归档至少隔 1 小时，避免频繁触网删服务器副本。
const ARCHIVE_MIN_GAP: i64 = 60 * 60 * 1000;

type ImapSession = imap::Session<native_tls::TlsStream<std::net::TcpStream>>;

/// 本地归档（自动存档）执行器，与 Electron 版语义一致：
/// 先把正文与全部附件落到本地，确认齐全后才删服务器副本，最后写 `archived_at`
/// 并把行搬进 MailDesk 本地收件箱。任何一步失败都跳过这封，服务器副本保持不动。
pub fn run(app: &AppHandle, account_id: &str) -> Result<Value, String> {
    let started = messages::now();
    let rule = db::with_db(app, |conn| Ok(rules::get_rule(conn, account_id)))?;
    let months = rule.get("months").and_then(Value::as_i64).unwrap_or(6);
    let scope = rule
        .get("scope")
        .and_then(Value::as_str)
        .unwrap_or("all")
        .to_string();
    let limit = rule
        .get("batchSize")
        .and_then(Value::as_i64)
        .unwrap_or(100)
        .clamp(1, 500);

    let candidates = db::with_db(app, |conn| {
        messages::archive_candidates(conn, account_id, months, &scope, limit)
    })?;

    let mut archived = 0usize;
    let mut skipped = 0usize;
    let mut failed = 0usize;
    let mut errors: Vec<String> = Vec::new();

    if !candidates.is_empty() {
        let account = db::with_db(app, |conn| accounts::get(conn, account_id))?
            .ok_or_else(|| "not-found: account".to_string())?;
        let password = db::with_db(app, |conn| Ok(accounts::read_password(conn, &account.id)))?
            .ok_or_else(|| "auth: 无法读取该账户的密码，请在设置里重新填写一次".to_string())?;
        let target = connection::target_from(&account);
        let mut session: Option<ImapSession> = None;

        for (id, folder_id, uid, _size) in candidates {
            let Some(folder) = db::with_db(app, |conn| folders::get(conn, &folder_id))? else {
                skipped += 1;
                continue;
            };
            // 1) 正文必须在本地：归档后服务器副本就没了，不能再懒加载
            let has_body = db::with_db(app, |conn| messages::has_body(conn, &id))?;
            if !has_body && body::fetch_body(app, &id).is_err() {
                skipped += 1;
                continue;
            }
            // 2) 附件逐个确认已缓存；任一失败整封跳过，绝不让「本地缺附件」的邮件删服务器副本
            let attachments = db::with_db(app, |conn| messages::attachments(conn, &id))?;
            let mut blocked = false;
            for item in attachments {
                if item.cached_at.is_some() {
                    continue;
                }
                if attachment::download_to_cache(app, &id, &item.id).is_err() {
                    blocked = true;
                    break;
                }
            }
            if blocked {
                skipped += 1;
                continue;
            }
            // 3) 本地齐全后才删服务器副本
            if session.is_none() {
                session = Some(connection::open(&target, &password)?);
            }
            let active = session.as_mut().expect("会话刚建立过");
            match delete_server_copy(active, &folder, uid) {
                Ok(()) => {}
                // 服务器上已经没有了（手机端删了 / 别处归档了）：本地缓存完整，按成功处理
                Err(error) if is_missing(&error) => {}
                Err(error) => {
                    failed += 1;
                    if errors.len() < 20 {
                        errors.push(format!("{}#{uid}: {error}", folder.path));
                    }
                    // 会话可能已被服务端断开：下一封重连
                    session = None;
                    continue;
                }
            }
            db::with_db(app, |conn| {
                messages::archive_into_local_folder(conn, &id, LOCAL_INBOX_ID, messages::now())
            })?;
            archived += 1;
        }
        if let Some(mut active) = session {
            let _ = active.logout();
        }
    }

    let result = json!({ "at": started, "archived": archived, "skipped": skipped, "failed": failed });
    // 回写上次运行结果（UI 的「上次归档」与自动归档的 1 小时间隔都靠它）
    let _ = db::with_db(app, |conn| {
        rules::save_rule(
            conn,
            account_id,
            &json!({ "lastRunAt": started, "lastResult": result.clone() }),
        )
    });
    if archived > 0 {
        crate::bridge::emit(
            app,
            "sync:event",
            &json!({
                "type": "archive",
                "accountId": account_id,
                "archived": archived,
                "skipped": skipped,
                "failed": failed
            }),
        );
    }
    if !errors.is_empty() {
        crate::log::warn(format!(
            "[archive] 失败 {} 封：{}",
            failed,
            errors.join(" | ")
        ));
    }
    Ok(result)
}

/// 自动归档：调用方每 6 小时检查一次；规则关闭或距上次运行不足 1 小时就跳过。
pub fn maybe_run_on_timer(app: &AppHandle) {
    let Ok(account_list) = db::with_db(app, |conn| accounts::list(conn)) else {
        return;
    };
    for account in account_list {
        let Ok(rule) = db::with_db(app, |conn| Ok(rules::get_rule(conn, &account.id))) else {
            continue;
        };
        if !rule.get("enabled").and_then(Value::as_bool).unwrap_or(false) {
            continue;
        }
        let last = rule.get("lastRunAt").and_then(Value::as_i64).unwrap_or(0);
        if last > 0 && messages::now() - last < ARCHIVE_MIN_GAP {
            continue;
        }
        if let Err(error) = run(app, &account.id) {
            eprintln!("[archive] 自动归档失败（{}）：{error}", account.email);
        }
    }
}

fn delete_server_copy(
    session: &mut ImapSession,
    folder: &folders::Folder,
    uid: i64,
) -> Result<(), String> {
    connection::select_folder(session, &folder.path)?;
    let set = uid.to_string();
    session
        .uid_store(&set, "+FLAGS.SILENT (\\Deleted)")
        .map_err(|error| error.to_string())?;
    session
        .uid_expunge(&set)
        .map_err(|error| error.to_string())?;
    Ok(())
}

/// 服务端「邮件已不存在」的常见措辞，与 Electron 版的 ARCHIVE_MISSING 对齐。
fn is_missing(text: &str) -> bool {
    let lower = text.to_lowercase();
    [
        "not found",
        "no such",
        "nonexistent",
        "does not exist",
        "unknown message",
        "invalid messageset",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
}
