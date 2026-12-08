use std::collections::HashMap;

use tauri::AppHandle;

use crate::db::{self, folders, messages};
use crate::sync::connection;

/// 把本地已读 / 星标变更尽力推回服务器：按文件夹分组、每组一次连接。
/// 失败不阻断本地状态（本地已经改完），下一轮对账会把服务器状态再拉回来。
pub fn push_flags(
    app: &AppHandle,
    ids: &[String],
    seen: Option<bool>,
    flagged: Option<bool>,
) -> Result<(), String> {
    let rows = db::with_db(app, |conn| {
        let mut rows = Vec::new();
        for id in ids {
            if let Some((folder_id, uid)) = messages::locator(conn, id)? {
                rows.push((folder_id, uid));
            }
        }
        Ok(rows)
    })?;
    if rows.is_empty() {
        return Ok(());
    }

    let mut groups: HashMap<String, Vec<i64>> = HashMap::new();
    for (folder_id, uid) in rows {
        groups.entry(folder_id).or_default().push(uid);
    }

    for (folder_id, uids) in groups {
        let folder = db::with_db(app, |conn| folders::get(conn, &folder_id))?;
        let Some(folder) = folder else {
            continue;
        };
        if folder.local {
            continue;
        }
        let set = uids
            .iter()
            .map(|uid| uid.to_string())
            .collect::<Vec<_>>()
            .join(",");
        let mut ops = Vec::new();
        if let Some(seen) = seen {
            ops.push(if seen {
                "+FLAGS.SILENT (\\Seen)"
            } else {
                "-FLAGS.SILENT (\\Seen)"
            });
        }
        if let Some(flagged) = flagged {
            ops.push(if flagged {
                "+FLAGS.SILENT (\\Flagged)"
            } else {
                "-FLAGS.SILENT (\\Flagged)"
            });
        }
        let _ = crate::sync::session::with_session(app, &folder.account_id, |session| {
            connection::select_folder(session, &folder.path)?;
            for op in &ops {
                match session.uid_store(&set, op) {
                    Ok(_) => {
                        #[cfg(debug_assertions)]
                        eprintln!("[store] 已推送 {} 封：{op}", set.split(',').count());
                    }
                    Err(error) => {
                        #[cfg(debug_assertions)]
                        eprintln!("[store] 推送失败：{error}");
                    }
                }
            }
            Ok(())
        });
    }
    Ok(())
}
