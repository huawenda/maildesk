use std::collections::HashSet;

use serde_json::Value;
use tauri::AppHandle;
use uuid::Uuid;

use crate::attachments;
use crate::db;
use crate::db::folders::UpsertFolder;
use crate::db::{accounts, folders, messages};
use crate::sync::connection;

struct ListedFolder {
    path: String,
    name: String,
    delimiter: Option<String>,
    no_select: bool,
    role: Option<String>,
    total_count: Option<i64>,
    unread_count: Option<i64>,
}

/// 路径最后一段就是文件夹自己的名字（完整 path 留给树形缩进用）。
fn folder_name(path: &str, delimiter: Option<&str>) -> String {
    let delim = delimiter.unwrap_or("/");
    let segment = path.rsplit(delim).next().unwrap_or(path);
    if segment.is_empty() {
        path.to_string()
    } else {
        segment.to_string()
    }
}

/// QQ / 163 不一定返回 SPECIAL-USE，按常见名称兜底识别系统文件夹。
fn role_from_name(name: &str) -> Option<String> {
    let lower = name.to_ascii_lowercase();
    let role = match lower.as_str() {
        "sent" | "sent messages" | "已发送" => "sent",
        "drafts" | "草稿箱" => "drafts",
        "deleted messages" | "trash" | "已删除" => "trash",
        "junk" | "spam" | "junk e-mail" | "垃圾邮件" => "junk",
        _ => return None,
    };
    Some(role.to_string())
}

/// 服务器返回的 SPECIAL-USE 在 imap crate 里落在 `NameAttribute::Custom`。
/// `\Archive` / `\All` 不映射成系统「归档」：用户的存档目录要留在自建目录树里。
fn role_of(path: &str, attributes: &[imap::types::NameAttribute<'_>]) -> Option<String> {
    if path.eq_ignore_ascii_case("INBOX") {
        return Some("inbox".to_string());
    }
    for attribute in attributes {
        if let imap::types::NameAttribute::Custom(name) = attribute {
            let role = match name.to_ascii_lowercase().as_str() {
                "\\sent" => "sent",
                "\\drafts" => "drafts",
                "\\trash" => "trash",
                "\\junk" => "junk",
                _ => continue,
            };
            return Some(role.to_string());
        }
    }
    None
}

fn role_order(role: Option<&str>) -> Option<i64> {
    match role {
        Some("inbox") => Some(0),
        Some("archive") => Some(1),
        Some("sent") => Some(2),
        Some("drafts") => Some(3),
        Some("junk") => Some(4),
        Some("trash") => Some(5),
        _ => None,
    }
}

/// 扫描服务器文件夹并写库，返回该账户最新的文件夹清单。
pub fn scan(app: &AppHandle, account_id: &str) -> Result<Value, String> {
    let (account, password) = db::with_db(app, |conn| {
        let account = accounts::get(conn, account_id)?
            .ok_or_else(|| "not-found: account".to_string())?;
        let password = accounts::read_password(conn, account_id);
        Ok((account, password))
    })?;
    let password = password
        .ok_or_else(|| "auth: 无法读取该账户的密码，请在设置里重新填写一次".to_string())?;

    let target = connection::target_from(&account);
    let mut session = connection::open(&target, &password)?;
    // 必须显式给 reference="" + pattern="*"：imapflow 的 list() 默认就是这个；
    // 传 None/None 会变成 `LIST "" ""`，只返回根层级，后续「清理服务器已删文件夹」会误删全库。
    let names = session
        .list(Some(""), Some("*"))
        .map_err(connection::map_imap_error)?;

    let mut listed: Vec<ListedFolder> = Vec::with_capacity(names.len());
    for name in &names {
        // 库里的 path 统一存 UTF-8（与 Electron/imapflow 一致），发命令时再编码回 UTF-7
        let path = crate::sync::mailbox::decode(name.name());
        let no_select = name
            .attributes()
            .iter()
            .any(|attribute| matches!(attribute, imap::types::NameAttribute::NoSelect));
        // \Noselect 容器没有自己的邮件：SELECT/STATUS 都会失败，直接跳过
        let status = if no_select {
            None
        } else {
            session
                .status(crate::sync::mailbox::literal(&path), "(MESSAGES UNSEEN)")
                .ok()
        };
        listed.push(ListedFolder {
            role: role_of(&path, name.attributes())
                .or_else(|| role_from_name(&folder_name(&path, name.delimiter()))),
            name: folder_name(&path, name.delimiter()),
            delimiter: name.delimiter().map(str::to_string),
            total_count: status.as_ref().map(|mailbox| mailbox.exists as i64),
            unread_count: status
                .as_ref()
                .map(|mailbox| mailbox.unseen.unwrap_or(0) as i64),
            no_select,
            path,
        });
    }
    let _ = session.logout();

    db::with_db(app, |conn| {
        persist(conn, account_id, &listed)?;
        serde_json::to_value(folders::list(conn, Some(account_id))?)
            .map_err(|error| format!("internal: {error}"))
    })
}

fn persist(
    conn: &rusqlite::Connection,
    account_id: &str,
    listed: &[ListedFolder],
) -> Result<(), String> {
    for item in listed {
        let existing = folders::find_by_path(conn, account_id, &item.path)?;
        let role = item
            .role
            .clone()
            .or_else(|| existing.as_ref().and_then(|folder| folder.role.clone()));
        let id = existing
            .as_ref()
            .map(|folder| folder.id.clone())
            .unwrap_or_else(|| Uuid::new_v4().to_string());
        let sort_order = role_order(role.as_deref())
            .or_else(|| existing.as_ref().map(|folder| folder.sort_order))
            .unwrap_or(0);
        // 新文件夹：系统箱默认显示、自建目录默认隐藏；已有文件夹保留用户选择。
        // 例外：本次才识别出系统角色（历史 role 为空）时补一次启用，避免「系统箱被隐藏」。
        let newly_identified = item.role.is_some()
            && existing
                .as_ref()
                .map(|folder| folder.role.is_none())
                .unwrap_or(false);
        let enabled = if item.no_select {
            false
        } else if newly_identified {
            true
        } else {
            existing
                .as_ref()
                .map(|folder| folder.enabled)
                .unwrap_or(role.is_some())
        };
        folders::upsert(
            conn,
            &UpsertFolder {
                id: id.clone(),
                account_id: account_id.to_string(),
                path: item.path.clone(),
                name: item.name.clone(),
                delimiter: item.delimiter.clone(),
                role,
                uid_validity: existing.as_ref().and_then(|folder| folder.uid_validity),
                uid_next: existing.as_ref().and_then(|folder| folder.uid_next),
                last_synced_uid: existing
                    .as_ref()
                    .map(|folder| folder.last_synced_uid)
                    .unwrap_or(0),
                total_count: item
                    .total_count
                    .or_else(|| existing.as_ref().map(|folder| folder.total_count))
                    .unwrap_or(0),
                unread_count: item
                    .unread_count
                    .or_else(|| existing.as_ref().map(|folder| folder.unread_count))
                    .unwrap_or(0),
                sort_order,
                backfill_uid: existing.as_ref().and_then(|folder| folder.backfill_uid),
                enabled,
            },
        )?;
        // upsert 不覆盖 enabled（那是用户选择），两种情况下要显式改：
        // 容器文件夹永远关掉；本次才识别出系统角色时补一次启用。
        if item.no_select {
            if existing.as_ref().map(|folder| folder.enabled).unwrap_or(false) {
                folders::set_enabled(conn, &id, false)?;
            }
        } else if newly_identified {
            folders::set_enabled(conn, &id, true)?;
        }
    }

    // 服务器上删掉的文件夹（网页版/手机端）要跟着删，否则侧栏会永远留着空壳。
    // 护栏：任何 IMAP 账户都必有 INBOX；扫描结果里没有 INBOX 说明这次 LIST 异常，
    // 此时绝不能按「服务器已删」清理本地库（2026-12-08 用 `LIST "" ""` 误删过一次）。
    let has_inbox = listed
        .iter()
        .any(|item| item.path.eq_ignore_ascii_case("INBOX") || item.role.as_deref() == Some("inbox"));
    if !has_inbox {
        return Ok(());
    }
    let seen: HashSet<&str> = listed.iter().map(|item| item.path.as_str()).collect();
    for folder in folders::list(conn, Some(account_id))? {
        if seen.contains(folder.path.as_str()) {
            continue;
        }
        for message_id in messages::ids_in_folder(conn, &folder.id)? {
            attachments::drop_message_cache(&message_id);
        }
        folders::delete_folder(conn, &folder.id)?;
    }
    Ok(())
}
