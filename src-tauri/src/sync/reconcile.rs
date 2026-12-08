use std::collections::HashMap;

use imap::types::Flag;
use serde_json::{json, Value};
use tauri::AppHandle;

use crate::attachments;
use crate::db::{self, accounts, folders, messages};
use crate::sync::connection;

/// 对账：把服务器侧的删除与已读/星标变化对齐到本地（只处理启用的收件箱）。
/// 新增邮件仍由轮询的增量 FETCH 负责；这里不拉新内容。
pub fn reconcile_inbox(app: &AppHandle) -> Result<Value, String> {
    let account_list = db::with_db(app, |conn| accounts::list(conn))?;
    let mut removed = 0usize;
    let mut flags = 0usize;
    let mut folders_done = 0usize;

    for account in account_list {
        let Some(password) =
            db::with_db(app, |conn| Ok(accounts::read_password(conn, &account.id)))?
        else {
            continue;
        };
        let folder_rows = db::with_db(app, |conn| folders::list(conn, Some(&account.id)))?;
        let inbox = folder_rows
            .iter()
            .find(|folder| folder.enabled && folder.role.as_deref() == Some("inbox"));
        let Some(inbox) = inbox else {
            continue;
        };
        let target = connection::target_from(&account);
        let mut session = connection::open(&target, &password)?;
        let (removed_here, flags_here) = reconcile_folder(app, &mut session, inbox)?;
        removed += removed_here;
        flags += flags_here;
        folders_done += 1;
        let _ = session.logout();
    }

    if removed + flags > 0 {
        crate::bridge::emit(
            app,
            "sync:event",
            &json!({
                "type": "reconcile",
                "added": 0,
                "removed": removed,
                "moved": 0,
                "flags": flags
            }),
        );
    }
    Ok(json!({ "removed": removed, "flags": flags, "folders": folders_done }))
}

fn reconcile_folder(
    app: &AppHandle,
    session: &mut imap::Session<native_tls::TlsStream<std::net::TcpStream>>,
    folder: &folders::Folder,
) -> Result<(usize, usize), String> {
    connection::select_folder(session, &folder.path)?;
    let fetches = session
        .uid_fetch("1:*", "(UID FLAGS)")
        .map_err(connection::map_imap_error)?;

    let mut server: HashMap<i64, (bool, bool)> = HashMap::new();
    for fetch in fetches.iter() {
        let Some(uid) = fetch.uid else {
            continue;
        };
        let seen = fetch.flags().iter().any(|flag| matches!(flag, Flag::Seen));
        let flagged = fetch
            .flags()
            .iter()
            .any(|flag| matches!(flag, Flag::Flagged));
        server.insert(uid as i64, (seen, flagged));
    }

    let local = db::with_db(app, |conn| messages::folder_uid_rows(conn, &folder.id))?;
    let mut delete_ids: Vec<String> = Vec::new();
    let mut mark_read: Vec<String> = Vec::new();
    let mut mark_flag: Vec<String> = Vec::new();

    for row in local {
        // 归档行是唯一副本，服务器上本来就没有
        if row.archived {
            continue;
        }
        match server.get(&row.uid) {
            None => delete_ids.push(row.id),
            Some((seen, flagged)) => {
                // 只做「服务器已读 / 已星标 → 本地」的正向对齐。
                // 本地已读还没有上行推送（M3 未做 STORE），反向覆盖会让用户刚点开的邮件又变未读。
                if *seen && !row.is_read {
                    mark_read.push(row.id.clone());
                }
                if *flagged && !row.is_flagged {
                    mark_flag.push(row.id.clone());
                }
            }
        }
    }

    let flags = mark_read.len() + mark_flag.len();
    db::with_db(app, |conn| {
        messages::delete_messages(conn, &delete_ids)?;
        if !mark_read.is_empty() {
            messages::set_read(conn, &mark_read, true)?;
        }
        if !mark_flag.is_empty() {
            messages::set_flagged(conn, &mark_flag, true)?;
        }
        Ok(())
    })?;
    for id in &delete_ids {
        attachments::drop_message_cache(id);
    }
    Ok((delete_ids.len(), flags))
}
