use std::time::Duration;

use serde_json::json;
use tauri::AppHandle;

use crate::db::{self, messages};

/// 一批补多少封：每封都要整封取回 + 解析，批小一点才能及时让出连接。
const BATCH: i64 = 8;
/// 单封之间的间隔，避免连续登录把服务端限流。
const MESSAGE_GAP: Duration = Duration::from_millis(150);

/// 正文后台链：按「最近优先」把缺正文的邮件补上（点开前就已在本地）。
/// 不做多连接并行，保持一条串行链；手动同步期间让路。
pub fn spawn(app: AppHandle) {
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(12));
        let mut total = 0i64;
        let mut done = 0i64;
        loop {
            if crate::sync::watcher::busy(&app) {
                std::thread::sleep(Duration::from_secs(2));
                continue;
            }
            let remaining = match db::with_db(&app, |conn| messages::count_needing_body(conn)) {
                Ok(value) => value,
                Err(_) => {
                    std::thread::sleep(Duration::from_secs(10));
                    continue;
                }
            };
            if remaining == 0 {
                if total > 0 {
                    emit_progress(&app, done, total, true);
                    total = 0;
                    done = 0;
                }
                std::thread::sleep(Duration::from_secs(60));
                continue;
            }
            if total == 0 {
                total = remaining;
                done = 0;
            }
            let ids = match db::with_db(&app, |conn| messages::needing_body_ids(conn, BATCH)) {
                Ok(ids) => ids,
                Err(_) => {
                    std::thread::sleep(Duration::from_secs(10));
                    continue;
                }
            };
            let mut folders: Vec<String> = Vec::new();
            let mut processed = 0i64;
            for id in &ids {
                if let Ok(Some((folder_id, _))) =
                    db::with_db(&app, |conn| messages::locator(conn, id))
                {
                    if !folders.contains(&folder_id) {
                        folders.push(folder_id);
                    }
                }
                if crate::sync::body::fetch_body(&app, id).is_ok() {
                    processed += 1;
                }
                std::thread::sleep(MESSAGE_GAP);
            }
            done += processed;
            if done > total {
                total = done;
            }
            let remaining_after =
                db::with_db(&app, |conn| messages::count_needing_body(conn)).unwrap_or(remaining);
            emit_progress(&app, done, total, remaining_after == 0);
            for folder_id in folders {
                crate::bridge::emit(
                    &app,
                    "sync:event",
                    &json!({ "type": "messages", "folderId": folder_id, "added": 0, "bodiesDone": true }),
                );
            }
            if remaining_after == 0 {
                total = 0;
                done = 0;
                std::thread::sleep(Duration::from_secs(60));
            } else if processed == 0 {
                // 整批都失败（超过 30MB、服务端拒绝）：慢一点再试，别空转
                std::thread::sleep(Duration::from_secs(30));
            } else {
                std::thread::sleep(Duration::from_millis(600));
            }
        }
    });
}

fn emit_progress(app: &AppHandle, done: i64, total: i64, finished: bool) {
    crate::bridge::emit(
        app,
        "sync:event",
        &json!({ "type": "bodies", "done": done, "total": total, "finished": finished }),
    );
}
