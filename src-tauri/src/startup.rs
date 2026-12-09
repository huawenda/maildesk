use std::sync::{Mutex, OnceLock};
use std::time::Instant;

/// 进程内只记一次启动时刻；各里程碑统一用 `[startup]` 前缀写日志，
/// 用来区分「Rust 启动路径」和「WebView2 初始化」各自耗时。
static START: OnceLock<Instant> = OnceLock::new();
static SEEN: OnceLock<Mutex<Vec<&'static str>>> = OnceLock::new();

fn start() -> &'static Instant {
    START.get_or_init(Instant::now)
}

pub fn mark(stage: &'static str) {
    let elapsed = start().elapsed().as_millis();
    crate::log::info(format!("[startup] {stage} +{elapsed} ms"));
}

pub fn mark_once(stage: &'static str) {
    let seen = SEEN.get_or_init(|| Mutex::new(Vec::new()));
    let mut guard = seen.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if !guard.contains(&stage) {
        guard.push(stage);
        drop(guard);
        mark(stage);
    }
}
