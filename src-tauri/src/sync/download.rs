use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, MutexGuard};
use std::thread;

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use crate::attachments;
use crate::db::{self, attachments as db_attachments, messages};
use crate::sync::attachment;

/// 会话内保留的手动下载完成记录条数（预取完成即丢）。
const KEEP_FINISHED: usize = 20;

/// 下载管理器：进行中的任务 + 最近完成的任务，供浮层 / 附件页的 `attachments:downloads` 快照读取。
#[derive(Default)]
pub struct DownloadManager {
    tasks: Mutex<HashMap<String, Task>>,
    cancel: Mutex<HashSet<String>>,
}

impl DownloadManager {
    // 下载线程 panic 过的锁直接接管，不能因为一次任务失败让整个附件页空白
    fn lock_tasks(&self) -> MutexGuard<'_, HashMap<String, Task>> {
        self.tasks
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn lock_cancel(&self) -> MutexGuard<'_, HashSet<String>> {
        self.cancel
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn is_canceled(&self, attachment_id: &str) -> bool {
        self.lock_cancel().contains(attachment_id)
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Task {
    attachment_id: String,
    message_id: String,
    filename: String,
    status: &'static str,
    source: &'static str,
    loaded: i64,
    total: Option<i64>,
    started_at: i64,
    finished_at: Option<i64>,
    path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

fn is_active(status: &str) -> bool {
    matches!(status, "downloading" | "prefetching")
}

fn manager(app: &AppHandle) -> tauri::State<'_, DownloadManager> {
    app.state::<DownloadManager>()
}

/// 当前会话的下载快照（按开始时间倒序），把进行中的排在最前。
pub fn snapshot(app: &AppHandle) -> Value {
    let state = manager(app);
    let map = state.lock_tasks();
    let mut list: Vec<Task> = map.values().cloned().collect();
    drop(map);
    list.sort_by(|a, b| b.started_at.cmp(&a.started_at));
    serde_json::to_value(list).unwrap_or_else(|_| json!([]))
}

/// 进行中的附件 id（附件页「下载中」筛选按它查库）。
pub fn active_ids(app: &AppHandle) -> Vec<String> {
    let state = manager(app);
    let map = state.lock_tasks();
    map.values()
        .filter(|task| is_active(task.status))
        .map(|task| task.attachment_id.clone())
        .collect()
}

fn emit_snapshot(app: &AppHandle) {
    crate::bridge::emit(app, "attachments:downloads", &snapshot(app));
}

fn emit_state(app: &AppHandle, task: &Task) {
    crate::bridge::emit(
        app,
        "attachments:state",
        &json!({
            "attachmentId": task.attachment_id,
            "messageId": task.message_id,
            "status": task.status,
            "source": task.source,
            "path": task.path,
            "error": task.error,
        }),
    );
}

fn emit_progress(app: &AppHandle, task: &Task, loaded: i64) {
    crate::bridge::emit(
        app,
        "attachments:progress",
        &json!({
            "attachmentId": task.attachment_id,
            "loaded": loaded,
            "total": task.total,
            "source": task.source,
        }),
    );
}

/// 预取完成不留记录；手动下载只留最近 20 条，进行中的不参与淘汰。
fn prune(map: &mut HashMap<String, Task>) {
    let finished: Vec<(String, &'static str, i64)> = map
        .values()
        .filter(|task| !is_active(task.status))
        .map(|task| {
            (
                task.attachment_id.clone(),
                task.source,
                task.finished_at.unwrap_or(task.started_at),
            )
        })
        .collect();
    let mut manual: Vec<(String, i64)> = Vec::new();
    for (id, source, at) in finished {
        if source == "prefetch" {
            map.remove(&id);
        } else {
            manual.push((id, at));
        }
    }
    manual.sort_by(|a, b| b.1.cmp(&a.1));
    for (id, _) in manual.into_iter().skip(KEEP_FINISHED) {
        map.remove(&id);
    }
}

/// 开始下载：立即返回，后台线程完成后再推快照与状态。同一条目重复触发直接复用进行中的任务。
pub fn start(
    app: &AppHandle,
    _message_id: &str,
    attachment_id: &str,
    source: &'static str,
) -> Result<Value, String> {
    if manager(app)
        .lock_tasks()
        .get(attachment_id)
        .map(|task| is_active(task.status))
        .unwrap_or(false)
    {
        return Ok(json!({ "ok": true }));
    }

    let meta = db::with_db(app, |conn| messages::attachment(conn, attachment_id))?
        .ok_or_else(|| "not-found: attachment".to_string())?;
    // 以库里的归属为准，避免调用方传错 messageId 导致缓存目录错位
    let message_id = meta.message_id.clone();
    let filename = meta.filename.clone().unwrap_or_else(|| "附件".to_string());
    let total = meta.size;
    let target = attachments::cache_path(&message_id, attachment_id, &filename);

    let started_at = messages::now();
    if attachments::cached_file(&target) {
        attachments::touch(&target);
        db::with_db(app, |conn| {
            db_attachments::set_cached(conn, attachment_id, messages::now())
        })?;
        let task = Task {
            attachment_id: attachment_id.to_string(),
            message_id,
            filename,
            status: "done",
            source,
            loaded: total.unwrap_or(0),
            total,
            started_at,
            finished_at: Some(messages::now()),
            path: Some(target.to_string_lossy().to_string()),
            error: None,
        };
        {
            let state = manager(app);
            let mut map = state.lock_tasks();
            map.insert(attachment_id.to_string(), task.clone());
            prune(&mut map);
        }
        emit_snapshot(app);
        return Ok(json!({ "ok": true, "path": task.path }));
    }

    let task = Task {
        attachment_id: attachment_id.to_string(),
        message_id: message_id.clone(),
        filename,
        status: if source == "prefetch" {
            "prefetching"
        } else {
            "downloading"
        },
        source,
        loaded: 0,
        total,
        started_at,
        finished_at: None,
        path: None,
        error: None,
    };
    insert_task(app, task);

    let handle = app.clone();
    let mid = message_id;
    let aid = attachment_id.to_string();
    thread::spawn(move || run(handle, mid, aid, source));
    Ok(json!({ "ok": true }))
}

/// 新邮件自动预取：同步执行（预取队列串行），已缓存 / 正在下载的直接跳过，不额外打扰界面。
pub fn prefetch_one(app: &AppHandle, attachment_id: &str) {
    if manager(app)
        .lock_tasks()
        .get(attachment_id)
        .map(|task| is_active(task.status))
        .unwrap_or(false)
    {
        return;
    }
    let Ok(Some(meta)) = db::with_db(app, |conn| messages::attachment(conn, attachment_id)) else {
        return;
    };
    let target = attachments::cache_path(
        &meta.message_id,
        attachment_id,
        meta.filename.as_deref().unwrap_or("附件"),
    );
    if attachments::cached_file(&target) {
        attachments::touch(&target);
        let _ = db::with_db(app, |conn| {
            db_attachments::set_cached(conn, attachment_id, messages::now())
        });
        return;
    }
    let task = Task {
        attachment_id: attachment_id.to_string(),
        message_id: meta.message_id.clone(),
        filename: meta.filename.clone().unwrap_or_else(|| "附件".to_string()),
        status: "prefetching",
        source: "prefetch",
        loaded: 0,
        total: meta.size,
        started_at: messages::now(),
        finished_at: None,
        path: None,
        error: None,
    };
    insert_task(app, task);

    let outcome = with_retry(app, &meta.message_id, attachment_id, "prefetch");
    if let Err(error) = &outcome {
        if !error.starts_with("canceled") {
            crate::log::warn(format!("[attach] 预取失败 {attachment_id}：{error}"));
        }
    }
    finish(app, attachment_id, &outcome);
}

/// 记录进行中的任务并推一次快照 / 状态 / 进度。
fn insert_task(app: &AppHandle, task: Task) {
    let attachment_id = task.attachment_id.clone();
    {
        let state = manager(app);
        let mut map = state.lock_tasks();
        map.insert(attachment_id.clone(), task.clone());
        prune(&mut map);
        state.lock_cancel().remove(&attachment_id);
    }
    emit_snapshot(app);
    emit_state(app, &task);
    emit_progress(app, &task, 0);
}

/// 后台执行：取信 → 写缓存（可取消、分段回报进度）→ 更新任务并推快照。
fn run(app: AppHandle, message_id: String, attachment_id: String, source: &'static str) {
    let outcome = with_retry(&app, &message_id, &attachment_id, source);
    finish(&app, &attachment_id, &outcome);
}

/// 网络类失败自动重试两次（连接由下载池在出错时丢弃，重试即新连接）。
fn with_retry(
    app: &AppHandle,
    message_id: &str,
    attachment_id: &str,
    source: &'static str,
) -> Result<String, String> {
    let mut attempt = 0;
    let mut outcome = run_once(app, message_id, attachment_id, source);
    while let Err(error) = &outcome {
        if manager(app).is_canceled(attachment_id)
            || !error.starts_with("network:")
            || attempt >= 2
        {
            break;
        }
        attempt += 1;
        crate::log::warn(format!(
            "[attach] {attachment_id} 下载中断，第 {attempt} 次重试：{error}"
        ));
        reset_progress(app, attachment_id);
        thread::sleep(std::time::Duration::from_millis(1200 * attempt as u64));
        outcome = run_once(app, message_id, attachment_id, source);
    }
    outcome
}

/// 任务收尾：写回状态、淘汰旧记录、推快照（cached 事件由下载函数自己发）。
fn finish(app: &AppHandle, attachment_id: &str, outcome: &Result<String, String>) {
    let canceled = manager(app).is_canceled(attachment_id);
    let (status, path, error) = match (outcome, canceled) {
        (_, true) => ("canceled", None, None),
        (Ok(path), false) => ("done", Some(path.clone()), None),
        (Err(error), false) => ("error", None, Some(error.clone())),
    };

    let updated = {
        let state = manager(app);
        let mut map = state.lock_tasks();
        let updated = map.get_mut(attachment_id).and_then(|task| {
            task.status = status;
            task.finished_at = Some(messages::now());
            task.path = path.clone();
            task.error = error.clone();
            if status == "done" {
                task.loaded = task.total.unwrap_or(task.loaded);
            }
            Some(task.clone())
        });
        prune(&mut map);
        state.lock_cancel().remove(attachment_id);
        updated
    };
    emit_snapshot(app);

    if let Some(task) = updated {
        // done 的 cached 状态由 download_to_cache_with 自己发（并顺手清掉进度），
        // 这里只补失败与取消，避免进度条在完成后停在 100%
        if matches!(status, "error" | "canceled") {
            emit_state(app, &task);
        }
    }
}

/// 单次下载尝试：进度回调写回任务并推给界面（附件页百分比 / 阅读器 chip）。
fn run_once(
    app: &AppHandle,
    message_id: &str,
    attachment_id: &str,
    source: &'static str,
) -> Result<String, String> {
    attachment::download_to_cache_with(
        app,
        message_id,
        attachment_id,
        source,
        &|| manager(app).is_canceled(attachment_id),
        &|loaded, total| {
            // 每段回来先更新任务，再把进度推给界面
            let current = {
                let state = manager(app);
                let mut map = state.lock_tasks();
                map.get_mut(attachment_id).map(|task| {
                    task.loaded = loaded;
                    if total.is_some() {
                        task.total = total;
                    }
                    task.clone()
                })
            };
            if let Some(task) = current {
                emit_progress(app, &task, loaded);
            }
        },
    )
}

/// 重试前把进度归零，避免界面停在上一轮的中途百分比。
fn reset_progress(app: &AppHandle, attachment_id: &str) {
    let current = {
        let state = manager(app);
        let mut map = state.lock_tasks();
        map.get_mut(attachment_id).map(|task| {
            task.loaded = 0;
            task.clone()
        })
    };
    if let Some(task) = current {
        emit_progress(app, &task, 0);
    }
}

/// 取消：立刻把任务标成 canceled（界面即时响应），后台线程在写盘前看到标记后放弃。
pub fn cancel(app: &AppHandle, attachment_id: &str) -> bool {
    let updated = {
        let state = manager(app);
        let mut map = state.lock_tasks();
        let updated = map.get_mut(attachment_id).and_then(|task| {
            if !is_active(task.status) {
                return None;
            }
            task.status = "canceled";
            task.finished_at = Some(messages::now());
            Some(task.clone())
        });
        if updated.is_some() {
            state.lock_cancel().insert(attachment_id.to_string());
        }
        updated
    };
    let Some(task) = updated else {
        return false;
    };
    emit_snapshot(app);
    emit_state(app, &task);
    true
}

/// 清空已完成/已取消/失败的记录（进行中的不动），返回清掉多少条。
pub fn clear(app: &AppHandle) -> usize {
    let removed = {
        let state = manager(app);
        let mut map = state.lock_tasks();
        let ids: Vec<String> = map
            .values()
            .filter(|task| !is_active(task.status))
            .map(|task| task.attachment_id.clone())
            .collect();
        for id in &ids {
            map.remove(id);
        }
        ids.len()
    };
    if removed > 0 {
        emit_snapshot(app);
    }
    removed
}

/// 在资源管理器里定位已下载的附件（优先用户另存路径，其次缓存）。
pub fn reveal(app: &AppHandle, attachment_id: &str) -> Result<bool, String> {
    let message_id = db::with_db(app, |conn| {
        messages::attachment(conn, attachment_id)?
            .map(|meta| meta.message_id)
            .ok_or_else(|| "not-found: attachment".to_string())
    })?;
    let value = crate::attachments_export::locate(app, &message_id, attachment_id, "reveal")?;
    Ok(value.get("ok").and_then(Value::as_bool).unwrap_or(false))
}
