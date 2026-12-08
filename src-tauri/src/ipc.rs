use std::sync::Mutex;

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use crate::db;
use crate::db::{accounts, archive, attachments, folders, messages, settings};
use crate::{attachments_export, env};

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

/// 同步状态快照：`sync:status` 读取，`sync:event` 的 `state` 事件推送同一份。
/// M3 阶段一只维护 disconnected / connecting / error / idle 四个状态。
pub struct SyncStatusState(pub Mutex<Value>);

impl SyncStatusState {
    pub fn new() -> Self {
        Self(Mutex::new(json!({ "state": "disconnected" })))
    }
}

/// 桥的唯一入口：前端 `window.mail` 的每个方法都落到这里。
/// 返回 `Err` 时字符串必须是 `"<code>: <说明>"`，前端 `describeIpcError` 依赖该格式。
#[tauri::command]
pub async fn ipc_request(app: AppHandle, cmd: String, args: Option<Value>) -> Result<Value, String> {
    dispatch(&app, &cmd, args)
}

fn to_value<T: Serialize>(value: T) -> Result<Value, String> {
    serde_json::to_value(value).map_err(|e| format!("internal: {e}"))
}

fn require_str(args: &Option<Value>, key: &str) -> Result<String, String> {
    args.as_ref()
        .and_then(|value| value.get(key))
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| format!("bad-request: 缺少 {key}"))
}

/// 单参通道：参数直接就是值（字符串），不是对象。
fn single_str(args: &Option<Value>) -> Result<String, String> {
    args.as_ref()
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| "bad-request: 参数必须是字符串".to_string())
}

fn id_list(value: &Value) -> Result<Vec<String>, String> {
    serde_json::from_value::<Vec<String>>(value.clone()).map_err(|e| format!("bad-request: {e}"))
}

/// 多参通道：JS 侧传数组，这里按位置取。
fn tuple_args(args: &Option<Value>) -> Result<&[Value], String> {
    args.as_ref()
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .ok_or_else(|| "bad-request: 参数必须是数组".to_string())
}

fn parse<T: serde::de::DeserializeOwned>(value: &Value, label: &str) -> Result<T, String> {
    serde_json::from_value(value.clone()).map_err(|e| format!("bad-request: {label} 不合法（{e}）"))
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

        // ── 账户 ────────────────────────────────────────────────────────────
        "accounts:list" => db::with_db(app, |conn| to_value(accounts::list(conn)?)),

        "accounts:test" => {
            let input: accounts::AccountInput = parse(
                &args.ok_or_else(|| "bad-request: 缺少账户参数".to_string())?,
                "账户",
            )?;
            Ok(crate::net::probe::probe(&input))
        }

        "accounts:create" => {
            let input: accounts::AccountInput = parse(
                &args.ok_or_else(|| "bad-request: 缺少账户参数".to_string())?,
                "账户",
            )?;
            db::with_db(app, |conn| to_value(accounts::create(conn, input)?))
        }

        "accounts:update" => {
            let id = require_str(&args, "id")?;
            let patch_value = args
                .as_ref()
                .and_then(|value| value.get("patch"))
                .cloned()
                .unwrap_or_else(|| json!({}));
            let patch: accounts::AccountPatch = parse(&patch_value, "账户补丁")?;
            db::with_db(app, |conn| to_value(accounts::update(conn, &id, patch)?))
        }

        "accounts:remove" => {
            let id = single_str(&args)?;
            db::with_db(app, |conn| {
                accounts::remove(conn, &id)?;
                Ok(Value::Null)
            })
        }

        // ── 文件夹 ──────────────────────────────────────────────────────────
        "folders:list" => {
            let account_id = args.as_ref().and_then(Value::as_str);
            db::with_db(app, |conn| to_value(folders::list(conn, account_id)?))
        }

        "folders:scan" => {
            let account_id = single_str(&args)?;
            crate::sync::scan::scan(app, &account_id)
        }

        "folders:local" => db::with_db(app, |conn| to_value(folders::list_local(conn)?)),

        "folders:usage" => {
            let account_id = single_str(&args)?;
            db::with_db(app, |conn| to_value(messages::folder_usage(conn, &account_id)?))
        }

        "folders:create-local" => {
            let name = single_str(&args)?;
            db::with_db(app, |conn| to_value(folders::create_local(conn, &name)?))
        }

        "folders:rename-local" => {
            let tuple = tuple_args(&args)?;
            let id = tuple
                .first()
                .and_then(Value::as_str)
                .ok_or_else(|| "bad-request: 缺少文件夹 id".to_string())?
                .to_string();
            let name = tuple
                .get(1)
                .and_then(Value::as_str)
                .ok_or_else(|| "bad-request: 缺少文件夹名".to_string())?
                .to_string();
            db::with_db(app, |conn| to_value(folders::rename_local(conn, &id, &name)?))
        }

        "folders:delete-local" => {
            let id = single_str(&args)?;
            db::with_db(app, |conn| {
                let deleted = folders::delete_local(conn, &id)?;
                Ok(json!({ "deleted": deleted }))
            })
        }

        "folders:reorder" => {
            let ids = id_list(&args.ok_or_else(|| "bad-request: 缺少排序列表".to_string())?)?;
            db::with_db(app, |conn| {
                folders::reorder(conn, &ids)?;
                Ok(Value::Null)
            })
        }

        "folders:set-enabled" => {
            let tuple = tuple_args(&args)?;
            let account_id = tuple
                .first()
                .and_then(Value::as_str)
                .ok_or_else(|| "bad-request: 缺少账户 id".to_string())?
                .to_string();
            let paths = tuple
                .get(1)
                .map(id_list)
                .transpose()?
                .unwrap_or_default();
            db::with_db(app, |conn| {
                folders::set_selection(conn, &account_id, &paths)?;
                to_value(folders::list(conn, Some(&account_id))?)
            })
        }

        // ── 归档 ────────────────────────────────────────────────────────────
        "archive:rule" => {
            let account_id = single_str(&args)?;
            db::with_db(app, |conn| Ok(archive::get_rule(conn, &account_id)))
        }

        "archive:save" => {
            let tuple = tuple_args(&args)?;
            let account_id = tuple
                .first()
                .and_then(Value::as_str)
                .ok_or_else(|| "bad-request: 缺少账户 id".to_string())?
                .to_string();
            let rule = tuple
                .get(1)
                .cloned()
                .ok_or_else(|| "bad-request: 缺少归档规则".to_string())?;
            db::with_db(app, |conn| archive::save_rule(conn, &account_id, &rule))
        }

        "archive:preview" => {
            let tuple = tuple_args(&args)?;
            let account_id = tuple
                .first()
                .and_then(Value::as_str)
                .ok_or_else(|| "bad-request: 缺少账户 id".to_string())?
                .to_string();
            let rule = archive::normalize(
                tuple
                    .get(1)
                    .ok_or_else(|| "bad-request: 缺少归档规则".to_string())?,
            );
            let months = rule.get("months").and_then(Value::as_i64).unwrap_or(6);
            let scope = rule
                .get("scope")
                .and_then(Value::as_str)
                .unwrap_or("all")
                .to_string();
            db::with_db(app, |conn| {
                messages::archive_preview(conn, &account_id, months, &scope)
            })
        }

        // ── 邮件（只读 + 本地标记） ─────────────────────────────────────────
        "messages:list" => {
            let folder_id = require_str(&args, "folderId")?;
            db::with_db(app, |conn| to_value(messages::list(conn, &folder_id)?))
        }

        "messages:get" => {
            let id = single_str(&args)?;
            // 本地没有正文时才回服务器取一次（点开邮件懒加载）
            let has_body = db::with_db(app, |conn| messages::has_body(conn, &id))?;
            if !has_body {
                crate::sync::body::fetch_body(app, &id)?;
            }
            db::with_db(app, |conn| to_value(messages::get(conn, &id)?))
        }

        "messages:summary" => {
            let id = single_str(&args)?;
            db::with_db(app, |conn| to_value(messages::summary(conn, &id)?))
        }

        "messages:set-read" => {
            let ids = id_list(
                args.as_ref()
                    .and_then(|value| value.get("ids"))
                    .ok_or_else(|| "bad-request: 缺少邮件 id 列表".to_string())?,
            )?;
            let read = args
                .as_ref()
                .and_then(|value| value.get("read"))
                .and_then(Value::as_bool)
                .ok_or_else(|| "bad-request: 缺少 read".to_string())?;
            db::with_db(app, |conn| messages::set_read(conn, &ids, read))?;
            // 本地已改完，再尽力把标记推回服务器（失败不阻断）
            let _ = crate::sync::store::push_flags(app, &ids, Some(read), None);
            Ok(Value::Null)
        }

        "messages:set-flagged" => {
            let ids = id_list(
                args.as_ref()
                    .and_then(|value| value.get("ids"))
                    .ok_or_else(|| "bad-request: 缺少邮件 id 列表".to_string())?,
            )?;
            let flagged = args
                .as_ref()
                .and_then(|value| value.get("flagged"))
                .and_then(Value::as_bool)
                .ok_or_else(|| "bad-request: 缺少 flagged".to_string())?;
            db::with_db(app, |conn| messages::set_flagged(conn, &ids, flagged))?;
            let _ = crate::sync::store::push_flags(app, &ids, None, Some(flagged));
            Ok(Value::Null)
        }

        "messages:unread-counts" => db::with_db(app, |conn| to_value(messages::unread_counts(conn)?)),

        // ── 搜索 ────────────────────────────────────────────────────────────
        "search:query" => {
            let q = require_str(&args, "q")?;
            let opts: messages::SearchOptions = args
                .as_ref()
                .and_then(|value| value.get("opts"))
                .map(|value| parse(value, "搜索条件"))
                .transpose()?
                .unwrap_or_default();
            db::with_db(app, |conn| to_value(messages::search(conn, &q, &opts)?))
        }

        "search:count" => {
            let q = require_str(&args, "q")?;
            let opts: messages::SearchOptions = args
                .as_ref()
                .and_then(|value| value.get("opts"))
                .map(|value| parse(value, "搜索条件"))
                .transpose()?
                .unwrap_or_default();
            db::with_db(app, |conn| Ok(json!(messages::count_search(conn, &q, &opts)?)))
        }

        // ── 附件管理页（只读列表；下载与删除在 M2） ──────────────────────────
        "attachments:list" => {
            let query: attachments::AttachmentListQuery = parse(
                &args.ok_or_else(|| "bad-request: 缺少查询条件".to_string())?,
                "附件查询",
            )?;
            db::with_db(app, |conn| {
                let (items, total) = attachments::list(conn, &query)?;
                Ok(json!({ "items": to_value(items)?, "total": total }))
            })
        }

        // M1 还没有下载管理器：快照返回空数组，让浮层 / 附件页正常渲染
        "attachments:downloads" => Ok(json!([])),

        // ── 附件导出侧（M2：本地缓存已有文件即可用） ────────────────────────
        "attachments:open" => {
            let message_id = require_str(&args, "messageId")?;
            let attachment_id = require_str(&args, "attachmentId")?;
            db::with_db(app, |conn| {
                attachments_export::open(app, conn, &message_id, &attachment_id)
            })
        }

        "attachments:preview" => {
            let message_id = require_str(&args, "messageId")?;
            let attachment_id = require_str(&args, "attachmentId")?;
            db::with_db(app, |conn| {
                attachments_export::preview(app, conn, &message_id, &attachment_id)
            })
        }

        "attachments:download" => {
            let message_id = require_str(&args, "messageId")?;
            let attachment_id = require_str(&args, "attachmentId")?;
            Ok(
                match crate::sync::attachment::download_to_cache(app, &message_id, &attachment_id) {
                    Ok(_) => json!({ "ok": true }),
                    Err(error) => json!({ "ok": false, "error": error }),
                },
            )
        }

        "attachments:locate" => {
            let message_id = require_str(&args, "messageId")?;
            let attachment_id = require_str(&args, "attachmentId")?;
            let action = require_str(&args, "action")?;
            db::with_db(app, |conn| {
                attachments_export::locate(app, conn, &message_id, &attachment_id, &action)
            })
        }

        "attachments:delete" => {
            let message_id = require_str(&args, "messageId")?;
            let attachment_id = require_str(&args, "attachmentId")?;
            db::with_db(app, |conn| {
                attachments_export::delete(conn, &message_id, &attachment_id)
            })
        }

        "attachments:save" => {
            let message_id = require_str(&args, "messageId")?;
            let attachment_id = require_str(&args, "attachmentId")?;
            db::with_db(app, |conn| {
                attachments_export::save(app, conn, &message_id, &attachment_id)
            })
        }

        "attachments:save-all" => {
            let message_id = single_str(&args)?;
            db::with_db(app, |conn| {
                attachments_export::save_all(app, conn, &message_id)
            })
        }

        // ── 设置 ────────────────────────────────────────────────────────────
        "settings:get" => db::with_db(app, |conn| settings::get_settings(conn)),

        "settings:set" => {
            let patch = args.ok_or_else(|| "bad-request: 缺少设置补丁".to_string())?;
            db::with_db(app, |conn| settings::set_settings(conn, &patch))
        }

        // M3 接同步引擎前先给前端一个稳定的空态，避免状态面板一直报错
        "sync:status" => {
            let state = app.state::<SyncStatusState>();
            let guard = state
                .0
                .lock()
                .map_err(|_| "internal: 同步状态锁已损坏".to_string())?;
            Ok(guard.clone())
        }
        "sync:overview" => Ok(json!({ "generatedAt": messages::now(), "accounts": [] })),
        "sync:now" => {
            let account_id = args.as_ref().and_then(Value::as_str);
            crate::sync::fetch::sync_now(app, account_id)
        }

        "folders:mark-read" => {
            let folder_id = single_str(&args)?;
            crate::sync::mutate::mark_folder_read(app, &folder_id)
        }
        "folders:trash-all" => {
            let folder_id = single_str(&args)?;
            crate::sync::mutate::trash_all(app, &folder_id)
        }
        "folders:empty" => {
            let folder_id = single_str(&args)?;
            crate::sync::mutate::empty_folder(app, &folder_id)
        }
        "archive:run" => {
            let account_id = single_str(&args)?;
            crate::sync::archive::run(app, &account_id)
        }
        "messages:delete" => {
            let ids = id_list(
                args.as_ref()
                    .and_then(|value| value.get("ids"))
                    .ok_or_else(|| "bad-request: 缺少邮件 id 列表".to_string())?,
            )?;
            let permanent = args
                .as_ref()
                .and_then(|value| value.get("permanent"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            crate::sync::mutate::delete_messages(app, &ids, permanent)
        }
        "messages:move" | "messages:copy" => {
            let ids = id_list(
                args.as_ref()
                    .and_then(|value| value.get("ids"))
                    .ok_or_else(|| "bad-request: 缺少邮件 id 列表".to_string())?,
            )?;
            let target = args
                .as_ref()
                .and_then(|value| value.get("targetFolderId"))
                .and_then(Value::as_str)
                .ok_or_else(|| "bad-request: 缺少 targetFolderId".to_string())?;
            let is_move = matches!(cmd, "messages:move");
            crate::sync::mutate::move_or_copy(app, &ids, target, is_move)
        }
        "sync:reconnect" => Err("internal: 同步引擎将在 M3 接入".to_string()),
        // 下载管理器在 M3 随连接层一起做：先给稳定的空返回，避免界面报错
        "attachments:reveal" | "attachments:cancel" => Ok(json!(false)),
        "attachments:clear-downloads" => Ok(Value::Null),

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
