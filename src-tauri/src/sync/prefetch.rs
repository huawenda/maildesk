use std::collections::{HashSet, VecDeque};
use std::sync::{Condvar, Mutex};
use std::thread;
use std::time::Duration;

use serde_json::Value;
use tauri::{AppHandle, Manager};

use crate::db::{self, messages, settings};

/// 待预取队列：新邮件先登记，等正文落库（附件元数据才有）再真正下载。
#[derive(Default)]
struct Queue {
    /// 正文还没解析完的邮件 id
    pending: HashSet<String>,
    /// 可以开始预取的邮件 id
    ready: VecDeque<String>,
}

#[derive(Default)]
pub struct PrefetchState {
    queue: Mutex<Queue>,
    signal: Condvar,
}

/// 预取 worker：串行处理（附件连接本身也是一条，串行更符合 QQ 的会话限制）。
pub fn spawn(app: AppHandle) {
    thread::spawn(move || {
        thread::sleep(Duration::from_secs(15));
        loop {
            let next = {
                let state = app.state::<PrefetchState>();
                let mut queue = state
                    .queue
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                while queue.ready.is_empty() {
                    queue = state
                        .signal
                        .wait(queue)
                        .unwrap_or_else(|poisoned| poisoned.into_inner());
                }
                queue.ready.pop_front()
            };
            let Some(message_id) = next else {
                continue;
            };
            prefetch_message(&app, &message_id);
            thread::sleep(Duration::from_millis(400));
        }
    });
}

/// 增量同步收到的新邮件：正文已在本地就直接入队，否则等正文写库后再入队。
/// 首次同步 / 历史回溯 / 补缺的邮件不经过这里（避免把整个邮箱的附件都下下来）。
pub fn track_new(app: &AppHandle, folder_id: &str, uids: &[i64]) {
    if uids.is_empty() || !enabled(app) {
        return;
    }
    let Ok(ids) = db::with_db(app, |conn| messages::ids_by_uids(conn, folder_id, uids)) else {
        return;
    };
    let mut ready: Vec<String> = Vec::new();
    let mut pending: Vec<String> = Vec::new();
    for id in ids {
        match db::with_db(app, |conn| messages::lacks_body(conn, &id)) {
            Ok(true) => pending.push(id),
            Ok(false) => ready.push(id),
            Err(_) => {}
        }
    }
    if ready.is_empty() && pending.is_empty() {
        return;
    }
    let state = app.state::<PrefetchState>();
    {
        let mut queue = state
            .queue
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        for id in pending {
            if !queue.ready.contains(&id) {
                queue.pending.insert(id);
            }
        }
        for id in ready {
            if !queue.ready.contains(&id) && !queue.pending.contains(&id) {
                queue.ready.push_back(id);
            }
        }
    }
    state.signal.notify_all();
}

/// 正文刚写库：之前登记的邮件现在可以预取附件了。
pub fn body_saved(app: &AppHandle, message_id: &str) {
    let state = app.state::<PrefetchState>();
    {
        let mut queue = state
            .queue
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if !queue.pending.remove(message_id) {
            return;
        }
        if !queue.ready.contains(&message_id.to_string()) {
            queue.ready.push_back(message_id.to_string());
        }
    }
    state.signal.notify_all();
}

fn prefetch_message(app: &AppHandle, message_id: &str) {
    if !enabled(app) {
        return;
    }
    let limit = max_bytes(app);
    let Ok(attachments) = db::with_db(app, |conn| messages::attachments(conn, message_id)) else {
        return;
    };
    for item in attachments {
        if let Some(limit) = limit {
            if item.size.unwrap_or(0) > limit {
                continue;
            }
        }
        crate::sync::download::prefetch_one(app, &item.id);
    }
}

fn enabled(app: &AppHandle) -> bool {
    setting(app, "attachmentPrefetch")
        .and_then(|value| value.as_bool())
        .unwrap_or(true)
}

/// 单个附件的预取上限（字节）；0 / 非法值 = 不限制。
fn max_bytes(app: &AppHandle) -> Option<i64> {
    let mb = setting(app, "attachmentPrefetchMaxMb").and_then(|value| value.as_i64())?;
    (mb > 0).then_some(mb.clamp(1, 1024) * 1024 * 1024)
}

fn setting(app: &AppHandle, key: &str) -> Option<Value> {
    db::with_db(app, |conn| settings::get_settings(conn))
        .ok()
        .and_then(|value| value.get(key).cloned())
}
