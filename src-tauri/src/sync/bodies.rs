use std::time::Duration;

use serde_json::json;
use tauri::AppHandle;

use crate::db::{self, messages, settings};

/// 一批补多少封：同一文件夹只登录一次，一批稍大一些以减少往返。
const BATCH: i64 = 16;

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
            let days = db::with_db(&app, |conn| Ok(settings::body_prefetch_days(conn))).unwrap_or(0);
            let remaining =
                match db::with_db(&app, |conn| messages::count_needing_body_since(conn, days)) {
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
            let ids = match db::with_db(&app, |conn| messages::needing_body_ids(conn, BATCH, days)) {
                Ok(ids) => ids,
                Err(_) => {
                    std::thread::sleep(Duration::from_secs(10));
                    continue;
                }
            };
            let folders: Vec<String> = ids
                .iter()
                .filter_map(|id| {
                    db::with_db(&app, |conn| messages::locator(conn, id))
                        .ok()
                        .flatten()
                        .map(|(folder_id, _)| folder_id)
                })
                .collect();
            // 同一文件夹只登录一次：逐封新建连接会被 QQ 限流
            let (processed, errors) = crate::sync::body::fetch_bodies(&app, &ids);
            for error in errors.iter().take(3) {
                crate::log::warn(format!("[bodies] {error}"));
            }
            done += processed as i64;
            if done > total {
                total = done;
            }
            let remaining_after =
                db::with_db(&app, |conn| messages::count_needing_body_since(conn, days))
                    .unwrap_or(remaining);
            emit_progress(&app, done, total, remaining_after == 0);
            for folder_id in folders {
                crate::bridge::emit(
                    &app,
                    "sync:event",
                    &json!({ "type": "messages", "folderId": folder_id, "added": 0, "bodiesDone": true }),
                );
            }
            if remaining_after == 0 {
                crate::log::info("[bodies] 正文补齐完成");
                total = 0;
                done = 0;
                // 新邮件通常 20 秒内开始补正文，不必等到 60 秒
                std::thread::sleep(Duration::from_secs(20));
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
