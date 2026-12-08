use serde_json::Value;
use tauri::{AppHandle, Manager};

/// 事件推送：走 WebView2 的脚本求值，由注入脚本里的 `__maildeskEmit` 分发给订阅者。
/// payload 先序列化成 JSON 文本再作为字符串字面量传入，避免在脚本里拼接对象。
pub fn emit(app: &AppHandle, channel: &str, payload: &Value) {
    // attachments:downloads 是双用通道（invoke 取快照 + 推送快照），不在纯事件表里
    debug_assert!(
        crate::ipc::EVENT_CHANNELS.contains(&channel) || channel == "attachments:downloads",
        "未登记的事件通道：{channel}"
    );
    let Some(win) = app.get_webview_window("main") else {
        return;
    };
    let Ok(payload_text) = serde_json::to_string(payload) else {
        return;
    };
    let Ok(channel_lit) = serde_json::to_string(channel) else {
        return;
    };
    let Ok(payload_lit) = serde_json::to_string(&payload_text) else {
        return;
    };
    let script = format!("window.__maildeskEmit&&window.__maildeskEmit({channel_lit},{payload_lit})");
    let _ = win.eval(&script);
}
