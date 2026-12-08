use std::collections::HashMap;

use serde_json::{json, Value};
use tauri::AppHandle;

use crate::attachments;
use crate::db::{self, accounts, folders, messages};
use crate::sync::connection;

/// 移动 / 复制到另一个服务器文件夹（同账户）。移动 = COPY + 标记 \Deleted + UID EXPUNGE。
/// 本地文件夹之间只做 SQL 搬移；服务器 → 本地需要先缓存正文/附件（同归档），暂不支持。
pub fn move_or_copy(
    app: &AppHandle,
    ids: &[String],
    target_folder_id: &str,
    is_move: bool,
) -> Result<Value, String> {
    let target = db::with_db(app, |conn| folders::get(conn, target_folder_id))?
        .ok_or_else(|| "not-found: folder".to_string())?;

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

    let mut moved = 0usize;
    let mut failed = 0usize;
    for (folder_id, items) in groups {
        let Some(folder) = db::with_db(app, |conn| folders::get(conn, &folder_id))? else {
            failed += items.len();
            continue;
        };
        if folder.account_id != target.account_id {
            failed += items.len();
            continue;
        }
        // 源就是目标（把邮件「移动」到当前文件夹）：无需动服务器
        if is_move && folder.id == target.id {
            moved += items.len();
            continue;
        }
        if folder.local {
            if target.local {
                let local_ids: Vec<String> = items.iter().map(|(id, _)| id.clone()).collect();
                db::with_db(app, |conn| {
                    messages::move_to_local_folder(conn, &local_ids, &target.id)
                })?;
                moved += local_ids.len();
            } else {
                // 本地 → 服务器需要 APPEND 上传，M3 暂不做
                failed += items.len();
            }
            continue;
        }
        if target.local {
            // 服务器 → 本地要先缓存正文与附件再删服务器副本（同归档），暂不支持
            failed += items.len();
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
        let remote = connection::target_from(&account);
        let mut session = match connection::open(&remote, &password) {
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
        let mut copied = false;
        for candidate in connection::candidates(&target.path) {
            if session
                .uid_copy(&set, crate::sync::mailbox::literal(&candidate))
                .is_ok()
            {
                copied = true;
                break;
            }
        }

        let expunged = copied && is_move;
        if expunged {
            let _ = session.uid_store(&set, "+FLAGS.SILENT (\\Deleted)");
            let _ = session.uid_expunge(&set);
            let local_ids: Vec<String> = items.iter().map(|(id, _)| id.clone()).collect();
            db::with_db(app, |conn| messages::delete_messages(conn, &local_ids))?;
            for id in &local_ids {
                attachments::drop_message_cache(id);
            }
        }
        if expunged {
            // QQ 在批量 UID EXPUNGE 后可能补发延迟的完成响应，紧接着 LOGOUT 会读到上一次的
            // tag，imap crate 直接断言 abort。这里不再发任何命令，直接丢弃连接。
            drop(session);
        } else {
            let _ = session.logout();
        }

        if copied {
            moved += items.len();
        } else {
            failed += items.len();
        }
    }

    // 本地文件夹没有 IMAP 游标可补，只有服务器目标需要后台补同步
    if moved > 0 && !target.local {
        refresh_target_async(app.clone(), target_folder_id.to_string(), moved);
    }
    crate::bridge::emit(
        app,
        "sync:event",
        &json!({ "type": "messages", "added": 0, "removed": 0, "moved": if is_move { moved } else { 0 }, "folderId": target_folder_id }),
    );
    if is_move {
        Ok(json!({ "moved": moved, "failed": failed }))
    } else {
        Ok(json!({ "copied": moved, "failed": failed }))
    }
}

/// COPY 返回 OK 之后，新副本在新连接里不一定立刻可见：QQ 对自定义文件夹实测会晚几秒到几十秒
/// （同一个会话里 SELECT 立刻能看到，换一个连接就可能还是旧状态）。目标文件夹又不在轮询范围内，
/// 所以放到后台线程里重试，命中后 `sync_folder` 会自己推 `sync:event` 让列表刷新。
/// 不阻塞命令返回：复制 / 移动的 Toast 用服务器 ACK 的数量，不等这里。
fn refresh_target_async(app: AppHandle, folder_id: String, expected: usize) {
    std::thread::spawn(move || {
        match crate::sync::fetch::refresh_folder_until(
            &app,
            &folder_id,
            expected,
            12,
            std::time::Duration::from_millis(2500),
        ) {
            Ok(0) => crate::log::warn(format!(
                "[mutate] 刷新目标文件夹后仍没有新邮件：{folder_id}"
            )),
            Ok(_) => {}
            Err(error) => {
                crate::log::warn(format!("[mutate] 刷新目标文件夹失败：{error}"))
            }
        }
    });
}

/// 整箱标为已读：服务端一次 `STORE 1:* +FLAGS \Seen`，本地一次 SQL。
/// 本地文件夹不联网，直接改库。
pub fn mark_folder_read(app: &AppHandle, folder_id: &str) -> Result<Value, String> {
    let folder = db::with_db(app, |conn| folders::get(conn, folder_id))?
        .ok_or_else(|| "not-found: folder".to_string())?;
    let updated = db::with_db(app, |conn| messages::count_unread(conn, &folder.id))?;
    if !folder.local {
        let account = db::with_db(app, |conn| accounts::get(conn, &folder.account_id))?
            .ok_or_else(|| "not-found: account".to_string())?;
        let password = db::with_db(app, |conn| Ok(accounts::read_password(conn, &account.id)))?
            .ok_or_else(|| "auth: 无法读取该账户的密码，请在设置里重新填写一次".to_string())?;
        let target = connection::target_from(&account);
        let mut session = connection::open(&target, &password)?;
        let mailbox = connection::select_folder(&mut session, &folder.path)?;
        if mailbox.exists > 0 {
            session
                .store("1:*", "+FLAGS.SILENT (\\Seen)")
                .map_err(connection::map_imap_error)?;
        }
        let _ = session.logout();
    }
    db::with_db(app, |conn| messages::mark_folder_read(conn, &folder.id))?;
    crate::bridge::emit(
        app,
        "sync:event",
        &json!({ "type": "messages", "folderId": folder.id, "added": 0 }),
    );
    Ok(json!({ "updated": updated }))
}

/// 清空文件夹：把邮件全部移到「已删除」（可恢复），不永久删除。
pub fn trash_all(app: &AppHandle, folder_id: &str) -> Result<Value, String> {
    let folder = db::with_db(app, |conn| folders::get(conn, folder_id))?
        .ok_or_else(|| "not-found: folder".to_string())?;
    let trash = db::with_db(app, |conn| folders::list(conn, Some(&folder.account_id)))?
        .into_iter()
        .find(|item| item.role.as_deref() == Some("trash"))
        .ok_or_else(|| "unsupported: 这个账户没有可用的「已删除」文件夹".to_string())?;
    if trash.id == folder.id {
        return Err("unsupported: 这个账户没有可用的「已删除」文件夹".to_string());
    }
    let ids = db::with_db(app, |conn| messages::ids_in_folder(conn, &folder.id))?;
    if ids.is_empty() {
        return Ok(json!({ "moved": 0, "failed": 0 }));
    }
    move_or_copy(app, &ids, &trash.id, true)
}

/// 清空文件夹（服务器与本地永久删除）。本地文件夹只删本地行。
pub fn empty_folder(app: &AppHandle, folder_id: &str) -> Result<Value, String> {
    let folder = db::with_db(app, |conn| folders::get(conn, folder_id))?
        .ok_or_else(|| "not-found: folder".to_string())?;
    let ids = db::with_db(app, |conn| messages::ids_in_folder(conn, &folder.id))?;

    if folder.local {
        db::with_db(app, |conn| {
            messages::clear_folder(conn, &folder.id)?;
            folders::reset_backfill_uid(conn, &folder.id)
        })?;
        for id in &ids {
            attachments::drop_message_cache(id);
        }
        crate::bridge::emit(
            app,
            "sync:event",
            &json!({ "type": "messages", "folderId": folder.id, "added": 0, "removed": ids.len() }),
        );
        return Ok(json!({ "deleted": ids.len(), "failed": 0 }));
    }

    let account = db::with_db(app, |conn| accounts::get(conn, &folder.account_id))?
        .ok_or_else(|| "not-found: account".to_string())?;
    let password = db::with_db(app, |conn| Ok(accounts::read_password(conn, &account.id)))?
        .ok_or_else(|| "auth: 无法读取该账户的密码，请在设置里重新填写一次".to_string())?;
    let target = connection::target_from(&account);
    let mut session = connection::open(&target, &password)?;
    let mailbox = connection::select_folder(&mut session, &folder.path)?;
    let server_before = mailbox.exists as i64;
    if server_before > 0 {
        session
            .store("1:*", "+FLAGS.SILENT (\\Deleted)")
            .map_err(connection::map_imap_error)?;
        session.expunge().map_err(connection::map_imap_error)?;
        // 批量 EXPUNGE 后这个会话的响应可能已错位，换一条新连接做复查
        drop(session);
        session = connection::open(&target, &password)?;
    }
    // QQ 对批量 EXPUNGE 不可靠：复查一次，还有残留就按失败返回，本地不动
    let after = connection::select_folder(&mut session, &folder.path)?;
    let remaining = after.exists as i64;
    let _ = session.logout();
    if remaining > 0 {
        return Ok(json!({
            "deleted": (ids.len() as i64 - remaining).max(0),
            "failed": remaining
        }));
    }

    db::with_db(app, |conn| {
        messages::clear_folder(conn, &folder.id)?;
        folders::reset_backfill_uid(conn, &folder.id)?;
        let uid_validity = after.uid_validity.map(|value| value as i64);
        let uid_next = after.uid_next.map(|value| value as i64);
        let cursor = uid_next.map(|next| (next - 1).max(0)).unwrap_or(0);
        folders::update_cursor(conn, &folder.id, uid_validity, uid_next, cursor)
    })?;
    for id in &ids {
        attachments::drop_message_cache(id);
    }
    crate::bridge::emit(
        app,
        "sync:event",
        &json!({ "type": "messages", "folderId": folder.id, "added": 0, "removed": ids.len() }),
    );
    Ok(json!({ "deleted": (ids.len() as i64).max(server_before), "failed": 0 }))
}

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
            // 批量 UID EXPUNGE 后不再发 LOGOUT：见 move_or_copy 里的说明
            drop(session);
        } else {
            let _ = session.logout();
        }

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

