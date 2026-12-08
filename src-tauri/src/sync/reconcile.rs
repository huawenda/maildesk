use std::collections::HashMap;

use imap::types::Flag;
use serde_json::{json, Value};
use tauri::AppHandle;

use crate::attachments;
use crate::db::{self, accounts, folders, messages};
use crate::sync::connection;

/// 对账：把服务器侧的删除与已读/星标变化对齐到本地。
/// `all_folders = false` 只对收件箱（每 3 分钟）；`true` 时覆盖所有启用文件夹（每 15 分钟）。
/// 新增邮件仍由轮询的增量 FETCH 负责；这里不拉新内容。
pub fn reconcile(app: &AppHandle, all_folders: bool) -> Result<Value, String> {
    let account_list = db::with_db(app, |conn| accounts::list(conn))?;
    let mut removed = 0usize;
    let mut flags = 0usize;
    let mut folders_done = 0usize;

    for account in account_list {
        let folder_rows = db::with_db(app, |conn| folders::list(conn, Some(&account.id)))?;
        let targets: Vec<folders::Folder> = folder_rows
            .into_iter()
            .filter(|folder| {
                folder.enabled
                    && !folder.local
                    && (all_folders || folder.role.as_deref() == Some("inbox"))
            })
            .collect();
        if targets.is_empty() {
            continue;
        }
        // 复用常驻连接
        match crate::sync::session::with_session(app, &account.id, |session| {
            let mut account_removed = 0usize;
            let mut account_flags = 0usize;
            let mut account_folders = 0usize;
            for folder in &targets {
                match reconcile_folder(app, session, folder) {
                    Ok((removed_here, flags_here)) => {
                        account_removed += removed_here;
                        account_flags += flags_here;
                        account_folders += 1;
                    }
                    Err(error) => {
                        // 连接状态可能已错位：丢弃连接，剩下的文件夹下一轮再来
                        crate::log::warn(format!("[reconcile] {} 失败：{error}", folder.path));
                        return Err(error);
                    }
                }
            }
            Ok((account_removed, account_flags, account_folders))
        }) {
            Ok((removed_here, flags_here, done_here)) => {
                removed += removed_here;
                flags += flags_here;
                folders_done += done_here;
            }
            Err(_) => {}
        }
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
    let mailbox = connection::select_folder(session, &folder.path)?;
    // 用有界范围而不是 1:*：QQ 对 1:* 的 UID 查询偶发返回无法解析的响应
    let highest = mailbox
        .uid_next
        .map(|next| next.saturating_sub(1))
        .unwrap_or(mailbox.exists)
        .max(0);
    let mut server: HashMap<i64, (bool, bool)> = HashMap::new();
    if highest > 0 {
        let fetches = session
            .uid_fetch(&format!("1:{highest}"), "(UID FLAGS)")
            .map_err(connection::map_imap_error)?;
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
