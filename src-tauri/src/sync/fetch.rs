use imap::types::Flag;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use crate::db::{self, accounts, folders, messages, settings};
use crate::sync::connection;

/// 非收件箱文件夹的首屏封数（与 Electron 的 SECONDARY_LIMIT 一致）。
const SECONDARY_LIMIT: i64 = 200;

/// 同步状态同时写进 managed state（`sync:status` 读）并推 `sync:event` 的 state 事件。
fn set_status(app: &AppHandle, status: Value) {
    if let Some(state) = app.try_state::<crate::ipc::SyncStatusState>() {
        if let Ok(mut guard) = state.0.lock() {
            *guard = status.clone();
        }
    }
    crate::bridge::emit(app, "sync:event", &json!({ "type": "state", "status": status }));
}

/// 一次手动同步：连接每个启用的 IMAP 账户，拉取新 UID 的头部写入本地库。
pub fn sync_now(app: &AppHandle, account_id: Option<&str>) -> Result<Value, String> {
    run_sync(app, account_id, false)
}

/// 后台轮询只刷新收件箱：60 秒一轮，命令量小，不容易被服务端限流。
pub fn sync_inbox(app: &AppHandle) -> Result<Value, String> {
    run_sync(app, None, true)
}

fn run_sync(
    app: &AppHandle,
    account_id: Option<&str>,
    only_inbox: bool,
) -> Result<Value, String> {
    let started = messages::now();
    set_status(app, json!({ "state": "connecting", "startedAt": started }));

    let result = sync_accounts(app, account_id, only_inbox);

    match &result {
        Ok(_) => set_status(
            app,
            json!({ "state": "idle", "startedAt": started, "lastSyncAt": messages::now() }),
        ),
        Err(error) => {
            // 后台轮询失败不推状态事件：否则每 60 秒弹一次 Toast。
            // 手动同步失败才提示用户。
            if !only_inbox {
                let message = error
                    .split_once(':')
                    .map(|(_, rest)| rest.trim())
                    .unwrap_or(error.as_str());
                set_status(
                    app,
                    json!({ "state": "error", "startedAt": started, "error": message }),
                );
            }
        }
    }
    result
}

fn sync_accounts(
    app: &AppHandle,
    account_id: Option<&str>,
    only_inbox: bool,
) -> Result<Value, String> {
    let targets = db::with_db(app, |conn| match account_id {
        Some(id) => Ok(accounts::get(conn, id)?.into_iter().collect::<Vec<_>>()),
        None => accounts::list(conn),
    })?;

    let mut added = 0usize;
    let mut synced_folders = 0usize;
    let mut errors: Vec<String> = Vec::new();
    for account in targets {
        let password = db::with_db(app, |conn| Ok(accounts::read_password(conn, &account.id)))?;
        let Some(password) = password else {
            // 手动同步单个账户时如实报错；全量同步（轮询 / 同步全部）跳过这个账户，
            // 不能让一个解不开的旧凭据把其它账户也拖下水。
            if account_id.is_some() {
                return Err("auth: 无法读取该账户的密码，请在设置里重新填写一次".to_string());
            }
            #[cfg(debug_assertions)]
            eprintln!("[sync] 账户 {} 没有可用凭据，已跳过", account.email);
            continue;
        };
        let target = connection::target_from(&account);
        let mut session = connection::open(&target, &password)?;
        let folder_rows = db::with_db(app, |conn| folders::list(conn, Some(&account.id)))?;
        for folder in folder_rows.iter().filter(|folder| {
            folder.enabled
                && !folder.local
                && (!only_inbox || folder.role.as_deref() == Some("inbox"))
        }) {
            // 单个文件夹失败（\Noselect 容器、权限、服务端怪癖）不能毁掉整轮同步
            match sync_folder(app, &mut session, folder) {
                Ok(count) => {
                    added += count;
                    synced_folders += 1;
                }
                Err(error) => errors.push(format!("{}: {error}", folder.name)),
            }
        }
        let _ = session.logout();
    }
    Ok(json!({
        "added": added,
        "folders": synced_folders,
        "errors": errors
    }))
}

/// 补同步一个服务器文件夹，直到看到 `expected` 封新邮件或试完 `attempts` 轮。
/// COPY 返回 OK 后，新副本在新连接里可能延迟可见（QQ 自定义文件夹实测会滞后几秒到几十秒），
/// 目标文件夹又不在轮询范围内，所以由调用方放到后台线程里跑。
/// 整轮**只登录一次**：每次重试都重连会被服务端当成高频登录。
pub fn refresh_folder_until(
    app: &AppHandle,
    folder_id: &str,
    expected: usize,
    attempts: usize,
    interval: std::time::Duration,
) -> Result<usize, String> {
    let folder = db::with_db(app, |conn| folders::get(conn, folder_id))?
        .ok_or_else(|| "not-found: folder".to_string())?;
    if folder.local {
        return Ok(0);
    }
    let account = db::with_db(app, |conn| accounts::get(conn, &folder.account_id))?
        .ok_or_else(|| "not-found: account".to_string())?;
    let password = db::with_db(app, |conn| Ok(accounts::read_password(conn, &account.id)))?
        .ok_or_else(|| "auth: 无法读取该账户的密码，请在设置里重新填写一次".to_string())?;
    let target = connection::target_from(&account);

    let mut added = 0usize;
    let mut last_error: Option<String> = None;
    let mut session: Option<imap::Session<native_tls::TlsStream<std::net::TcpStream>>> = None;
    for attempt in 0..attempts {
        if added >= expected {
            break;
        }
        if attempt > 0 {
            std::thread::sleep(interval);
        }
        // 每轮重读游标：上一轮已经落库的新 UID 不再重复拉
        let Some(folder) = db::with_db(app, |conn| folders::get(conn, folder_id))? else {
            break;
        };
        if session.is_none() {
            session = Some(connection::open(&target, &password)?);
        }
        let active = session.as_mut().expect("会话刚建立过");
        match sync_folder(app, active, &folder) {
            Ok(count) => added += count,
            Err(error) => {
                // 会话可能已被服务端断开：下一轮重连，错误留到最后再报
                last_error = Some(error);
                if let Some(mut broken) = session.take() {
                    let _ = broken.logout();
                }
            }
        }
    }
    if let Some(mut active) = session {
        let _ = active.logout();
    }
    if added == 0 {
        if let Some(error) = last_error {
            return Err(error);
        }
    }
    Ok(added)
}

fn sync_folder(
    app: &AppHandle,
    session: &mut imap::Session<native_tls::TlsStream<std::net::TcpStream>>,
    folder: &folders::Folder,
) -> Result<usize, String> {
    // QQ 的 LIST 名与实际 SELECT 名不一致，别名重试统一在 connection::select_folder 里
    let mailbox = connection::select_folder(session, &folder.path)?;
    let uid_validity = mailbox.uid_validity.map(|value| value as i64);
    let uid_next = mailbox.uid_next.map(|value| value as i64);

    // UIDVALIDITY 变化：服务器 UID 全部失效，整箱重拉（本地归档保留）
    let reset = folder.uid_validity.is_some() && uid_validity != folder.uid_validity;
    if reset {
        db::with_db(app, |conn| {
            messages::reset_after_uid_validity(conn, &folder.id)?;
            folders::reset_backfill_uid(conn, &folder.id)
        })?;
    }

    // 首次同步（含 UIDVALIDITY 重置后）只铺首屏窗口，更早的历史交给后台回溯；
    // 增量轮次仍从游标 + 1 开始。窗口按 UID 跨度算，UID 空洞时实际会少一些。
    let first_sync = reset || folder.last_synced_uid <= 0;
    let start = if first_sync {
        let limit = if folder.role.as_deref() == Some("inbox") {
            db::with_db(app, |conn| Ok(settings::page_size(conn)))?
        } else {
            SECONDARY_LIMIT
        };
        let highest = uid_next.unwrap_or(0).max(0);
        (highest - limit + 1).max(1)
    } else {
        folder.last_synced_uid + 1
    };
    let range = format!("{start}:*");
    let fetches = session
        .uid_fetch(&range, "(UID FLAGS INTERNALDATE ENVELOPE RFC822.SIZE)")
        .map_err(connection::map_imap_error)?;

    let mut items: Vec<messages::Incoming> = Vec::new();
    // UIDVALIDITY 变化时服务器 UID 全部重排，游标必须从 0 起算：本次 fetch 若为空，
    // 把旧游标连同新 UIDVALIDITY 写回会让之后永远从「旧值 + 1」拉，整箱再也同步不到。
    let mut max_uid = if reset { 0 } else { folder.last_synced_uid };
    for fetch in fetches.iter() {
        let Some(uid) = fetch.uid else {
            continue;
        };
        let uid = uid as i64;
        // `n:*` 在 n 大于最大 UID 时会返回最后一封，必须过滤
        if uid < start {
            continue;
        }
        max_uid = max_uid.max(uid);
        items.push(to_incoming(fetch));
    }

    let added = if items.is_empty() {
        0
    } else {
        db::with_db(app, |conn| messages::save_incoming(conn, &folder.id, &items))?
    };
    db::with_db(app, |conn| {
        folders::update_cursor(conn, &folder.id, uid_validity, uid_next, max_uid)
    })?;
    if added > 0 {
        crate::bridge::emit(
            app,
            "sync:event",
            &json!({ "type": "messages", "folderId": folder.id, "added": added }),
        );
    }
    Ok(added)
}

pub(crate) fn to_incoming(fetch: &imap::types::Fetch) -> messages::Incoming {
    let envelope = fetch.envelope();
    let subject = envelope
        .and_then(|value| value.subject)
        .map(decode_mime_text);
    let message_id = envelope
        .and_then(|value| value.message_id)
        .map(|raw| String::from_utf8_lossy(raw).to_string());

    let first_from = envelope
        .and_then(|value| value.from.as_ref())
        .and_then(|list| list.first());
    let from_name = first_from
        .and_then(|address| address.name)
        .map(decode_mime_text)
        .filter(|name| !name.is_empty());
    let from_addr = first_from.and_then(address_string);

    let to = envelope
        .and_then(|value| value.to.as_ref())
        .map(|list| list.iter().filter_map(to_address).collect())
        .unwrap_or_default();
    let cc = envelope
        .and_then(|value| value.cc.as_ref())
        .map(|list| list.iter().filter_map(to_address).collect())
        .unwrap_or_default();

    let sent_at = envelope
        .and_then(|value| value.date)
        .and_then(|raw| {
            let text = String::from_utf8_lossy(raw).to_string();
            mailparse::dateparse(&text).ok().map(|seconds| seconds * 1000)
        })
        .or_else(|| fetch.internal_date().map(|date| date.timestamp_millis()));

    let is_read = fetch.flags().iter().any(|flag| matches!(flag, Flag::Seen));
    let is_flagged = fetch
        .flags()
        .iter()
        .any(|flag| matches!(flag, Flag::Flagged));

    messages::Incoming {
        uid: fetch.uid.map(|uid| uid as i64).unwrap_or(0),
        message_id,
        subject,
        from_name,
        from_addr,
        to,
        cc,
        sent_at,
        size: fetch.size.map(|size| size as i64),
        is_read,
        is_flagged,
    }
}

/// 信封里的地址是 `mailbox` + `host` 两段，拼成 `user@host`。
fn address_string(address: &imap_proto::types::Address<'_>) -> Option<String> {
    let mailbox = address
        .mailbox
        .map(|raw| String::from_utf8_lossy(raw).to_string())
        .unwrap_or_default();
    let host = address
        .host
        .map(|raw| String::from_utf8_lossy(raw).to_string())
        .unwrap_or_default();
    if mailbox.is_empty() && host.is_empty() {
        None
    } else {
        Some(format!("{mailbox}@{host}"))
    }
}

fn to_address(address: &imap_proto::types::Address<'_>) -> Option<messages::Address> {
    let value = address_string(address)?;
    Some(messages::Address {
        name: address.name.map(decode_mime_text).unwrap_or_default(),
        address: value,
    })
}

/// 主题 / 发件人显示名按 RFC2047 解码（`=?utf-8?B?...?=`），交给 mailparse。
fn decode_mime_text(raw: &[u8]) -> String {
    let mut header = b"X-Header: ".to_vec();
    header.extend_from_slice(raw);
    mailparse::parse_header(&header)
        .map(|(parsed, _)| parsed.get_value())
        .unwrap_or_else(|_| String::from_utf8_lossy(raw).to_string())
}
