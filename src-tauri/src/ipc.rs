use std::sync::Mutex;

use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use crate::env;

/// 事件通道（Rust → 前端推送），与 `src/shared/channels.ts` 一一对应。
pub const EVENT_CHANNELS: &[&str] = &[
    "window:state",
    "attachments:progress",
    "attachments:state",
    "sync:event",
    "notify:open",
];

/// 全部通道镜像（59 个 invoke + 5 个纯事件），由 `scripts/check-tauri-commands.mjs` 与
/// `src/shared/channels.ts` 对账；新增通道必须先改 TS 侧。
pub const CHANNELS: &[&str] = &[
    "app:info",
    "app:open-external",
    "app:chrome",
    "app:log-path",
    "app:open-log-folder",
    "window:minimize",
    "window:toggle-maximize",
    "window:close",
    "window:is-maximized",
    "window:state",
    "accounts:list",
    "accounts:test",
    "accounts:create",
    "accounts:update",
    "accounts:remove",
    "folders:list",
    "folders:scan",
    "folders:set-enabled",
    "folders:reorder",
    "folders:mark-read",
    "folders:empty",
    "folders:trash-all",
    "folders:usage",
    "folders:local",
    "folders:create-local",
    "folders:rename-local",
    "folders:delete-local",
    "archive:rule",
    "archive:save",
    "archive:preview",
    "archive:run",
    "messages:list",
    "messages:get",
    "messages:summary",
    "messages:set-read",
    "messages:set-flagged",
    "messages:unread-counts",
    "messages:move",
    "messages:copy",
    "messages:delete",
    "attachments:save",
    "attachments:save-all",
    "attachments:preview",
    "attachments:open",
    "attachments:progress",
    "attachments:downloads",
    "attachments:cancel",
    "attachments:reveal",
    "attachments:clear-downloads",
    "attachments:list",
    "attachments:download",
    "attachments:locate",
    "attachments:delete",
    "attachments:state",
    "search:query",
    "search:count",
    "sync:now",
    "sync:status",
    "sync:overview",
    "sync:reconnect",
    "sync:event",
    "notify:open",
    "settings:get",
    "settings:set",
];

/// M0 阶段设置只放内存（`settings:get` 返回默认值、`settings:set` 合并后返回）；
/// M1 换成 `rusqlite` 的 `setting` 表后行为对齐 Electron。
pub struct SettingsState(Mutex<Value>);

impl SettingsState {
    pub fn new() -> Self {
        Self(Mutex::new(default_settings()))
    }
}

/// 与 `src/main/db/settings.ts` 的 `DEFAULT_SETTINGS` 保持一致。
pub fn default_settings() -> Value {
    json!({
        "density": "standard",
        "sidebarCollapsed": false,
        "fontSize": 14,
        "pageSize": 200,
        "remoteImages": true,
        "autoRead": true,
        "theme": "default",
        "darkHtmlBody": false,
        "standardThreeLines": false,
        "groupHeadersNonCompact": true,
        "stickyGroupHeaders": true,
        "showTimeNonCompact": true,
        "folderCountModes": {},
        "closeToTray": false,
        "windowRoundedCorners": true,
        "fitWidth": false,
        "attachmentPrefetch": true,
        "attachmentPrefetchMaxMb": 0,
        "bodyConcurrency": 5,
        "bodyPrefetchDays": 0
    })
}

/// 桥的唯一入口：前端 `window.mail` 的每个方法都落到这里。
/// 返回 `Err` 时字符串必须是 `"<code>: <说明>"`，前端 `describeIpcError` 依赖该格式。
#[tauri::command]
pub fn ipc_request(app: AppHandle, cmd: String, args: Option<Value>) -> Result<Value, String> {
    dispatch(&app, &cmd, args)
}

fn dispatch(app: &AppHandle, cmd: &str, args: Option<Value>) -> Result<Value, String> {
    // 通道表是 TS 侧的镜像：拼错通道名属于前端 bug，直接按 bad-request 拒绝，
    // 而不是落进「尚未迁移」的兜底里假装成未实现。
    if !CHANNELS.contains(&cmd) {
        return Err(format!("bad-request: 未知通道 {cmd}"));
    }

    match cmd {
        "app:info" => Ok(json!({
            "version": env!("CARGO_PKG_VERSION"),
            // 类型仍是 AppInfo.electron（TS 侧契约不变），这里填 WebView2 标识
            "electron": "webview2",
            "platform": "win32"
        })),

        "app:open-external" => {
            let url = args
                .as_ref()
                .and_then(Value::as_str)
                .ok_or_else(|| "bad-request: 缺少链接".to_string())?;
            // 邮件里的链接：网页外链与 mailto/tel 交给系统；file:/javascript: 等一律拒绝
            if !(url.starts_with("https://")
                || url.starts_with("http://")
                || url.starts_with("mailto:")
                || url.starts_with("tel:"))
            {
                return Err("bad-request: 仅允许 http/https/mailto/tel 链接".to_string());
            }
            use tauri_plugin_opener::OpenerExt;
            app.opener()
                .open_url(url.to_string(), None::<&str>)
                .map_err(|e| format!("internal: {e}"))?;
            Ok(Value::Null)
        }

        "app:chrome" => {
            let background = args
                .as_ref()
                .and_then(|v| v.get("background"))
                .and_then(Value::as_str)
                .ok_or_else(|| "bad-request: 缺少 background".to_string())?;
            let (r, g, b) = parse_hex(background)
                .ok_or_else(|| "bad-request: background 必须是 #rrggbb".to_string())?;
            if let Some(win) = app.get_webview_window("main") {
                win.set_background_color(Some(tauri::window::Color(r, g, b, 255)))
                    .map_err(|e| format!("internal: {e}"))?;
            }
            Ok(Value::Null)
        }

        "app:log-path" => Ok(json!(env::log_path().to_string_lossy())),

        "app:open-log-folder" => {
            let path = env::log_path();
            if !path.exists() {
                return Ok(json!(false));
            }
            use tauri_plugin_opener::OpenerExt;
            app.opener()
                .reveal_item_in_dir(&path)
                .map_err(|e| format!("internal: {e}"))?;
            Ok(json!(true))
        }

        "window:minimize" => {
            if let Some(win) = app.get_webview_window("main") {
                win.minimize().map_err(|e| format!("internal: {e}"))?;
            }
            Ok(Value::Null)
        }

        "window:toggle-maximize" => {
            if let Some(win) = app.get_webview_window("main") {
                let maximized = win.is_maximized().unwrap_or(false);
                if maximized {
                    win.unmaximize().map_err(|e| format!("internal: {e}"))?;
                } else {
                    win.maximize().map_err(|e| format!("internal: {e}"))?;
                }
            }
            Ok(Value::Null)
        }

        "window:close" => {
            if let Some(win) = app.get_webview_window("main") {
                win.close().map_err(|e| format!("internal: {e}"))?;
            }
            Ok(Value::Null)
        }

        "window:is-maximized" => {
            let maximized = app
                .get_webview_window("main")
                .and_then(|win| win.is_maximized().ok())
                .unwrap_or(false);
            Ok(json!(maximized))
        }

        "settings:get" => {
            let state = app.state::<SettingsState>();
            let guard = state.0.lock().map_err(|_| "db: 设置锁已损坏".to_string())?;
            Ok(guard.clone())
        }

        "settings:set" => {
            let patch = args.ok_or_else(|| "bad-request: 缺少设置补丁".to_string())?;
            let state = app.state::<SettingsState>();
            let mut guard = state.0.lock().map_err(|_| "db: 设置锁已损坏".to_string())?;
            if let (Value::Object(base), Value::Object(patch_map)) = (&mut *guard, patch) {
                for (key, value) in patch_map {
                    base.insert(key, value);
                }
            }
            Ok(guard.clone())
        }

        // M1–M4 逐个补上；M0 先让通道表完整、前端调用能拿到明确的错误而不是崩掉。
        other => Err(format!("internal: 通道尚未迁移（{other}）")),
    }
}

fn parse_hex(value: &str) -> Option<(u8, u8, u8)> {
    let hex = value.strip_prefix('#')?;
    if hex.len() != 6 {
        return None;
    }
    let r = u8::from_str_radix(&hex[0..2], 16).ok()?;
    let g = u8::from_str_radix(&hex[2..4], 16).ok()?;
    let b = u8::from_str_radix(&hex[4..6], 16).ok()?;
    Some((r, g, b))
}
