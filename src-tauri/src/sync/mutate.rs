use std::collections::HashMap;

use serde_json::{json, Value};
use tauri::AppHandle;

use crate::attachments;
use crate::db::{self, accounts, folders, messages};
use crate::sync::connection;

/// 本地发起的删除，语义与 Electron 版一致：
/// - 默认进服务器垃圾箱（COPY 到 trash + 标记 `\Deleted`），本地行直接删掉；
/// - 没有垃圾箱或 `permanent = true` 时只标记删除（永久删除额外 `UID EXPUNGE`）；
/// - 本地账户直接删行。
/// 不主动 EXPUNGE 非永久删除：避免把用户此前标记过删除的邮件一起物理清掉。
pub fn delete_messages(app: &AppHandle, ids: &[String], permanent: bool) -> Result<Value, String> {
    let rows = db::with_db(app, |conn| {
        let mut rows = Vec::new();
        for id in ids {
            if let Some((folder_id, uid)) = messages::locator(conn, id)? {
                rows.push((id.clone(), folder_id, uid));
            }
        }
        Ok(rows)
    })?;

    let mut groups: HashMap<String, Vec<(String, i64)>> = HashMap::new();
    for (id, folder_id, uid) in rows {
        groups.entry(folder_id).or_default().push((id, uid));
    }

    let mut deleted = 0usize;
    let mut failed = 0usize;
    for (folder_id, items) in groups {
        let Some(folder) = db::with_db(app, |conn| folders::get(conn, &folder_id))? else {
            failed += items.len();
            continue;
        };
        let local_ids: Vec<String> = items.iter().map(|(id, _)| id.clone()).collect();

        if folder.local {
            // attachment 表是 ON DELETE CASCADE，删 message 会带走附件行
            db::with_db(app, |conn| messages::delete_messages(conn, &local_ids))?;
            for id in &local_ids {
                attachments::drop_message_cache(id);
            }
            deleted += local_ids.len();
            continue;
        }

        let Some(account) =
            db::with_db(app, |conn| accounts::get(conn, &folder.account_id))?
        else {
            failed += items.len();
            continue;
        };
        let Some(password) =
            db::with_db(app, |conn| Ok(accounts::read_password(conn, &account.id)))?
        else {
            failed += items.len();
            continue;
        };
        let target = connection::target_from(&account);
        let mut session = match connection::open(&target, &password) {
            Ok(session) => session,
            Err(_) => {
                failed += items.len();
                continue;
            }
        };
        if connection::select_folder(&mut session, &folder.path).is_err() {
            let _ = session.logout();
            failed += items.len();
            continue;
        }

        let set = items
            .iter()
            .map(|(_, uid)| uid.to_string())
            .collect::<Vec<_>>()
            .join(",");

        if !permanent {
            let trash = db::with_db(app, |conn| folders::list(conn, Some(&account.id)))?
                .into_iter()
                .find(|item| item.enabled && item.role.as_deref() == Some("trash"));
            if let Some(trash) = trash.filter(|trash| trash.id != folder.id) {
                for candidate in connection::candidates(&trash.path) {
                    if session
                        .uid_copy(&set, crate::sync::mailbox::literal(&candidate))
                        .is_ok()
                    {
                        break;
                    }
                }
            }
        }

        let marked = session
            .uid_store(&set, "+FLAGS.SILENT (\\Deleted)")
            .is_ok();
        if permanent {
            let _ = session.uid_expunge(&set);
        }
        let _ = session.logout();

        if marked {
            db::with_db(app, |conn| messages::delete_messages(conn, &local_ids))?;
            for id in &local_ids {
                attachments::drop_message_cache(id);
            }
            deleted += local_ids.len();
        } else {
            failed += items.len();
        }
    }

    crate::bridge::emit(
        app,
        "sync:event",
        &json!({ "type": "messages", "added": 0, "removed": deleted, "moved": 0 }),
    );
    Ok(json!({ "deleted": deleted, "failed": failed }))
}
