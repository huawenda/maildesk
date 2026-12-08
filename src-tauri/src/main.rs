#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod attachments;
mod attachments_export;
mod bridge;
mod db;
// M4 起才会用到（窗口状态路径）；数据目录 / 附件目录 / 日志路径已被使用
#[allow(dead_code)]
mod env;
mod ipc;
mod net;
mod security;
mod sync;

use tauri::{Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .manage(ipc::SyncStatusState::new())
        .invoke_handler(tauri::generate_handler![ipc::ipc_request])
        .setup(|app| {
            // 数据目录复用 %APPDATA%\maildesk：老库直接可见，不需要重新登录
            app.manage(db::open().map_err(std::io::Error::other)?);

            // 附件缓存启动清理：LRU 收上限 + 补扫 v11 之前的缓存标记，不阻塞窗口
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                let result = db::with_db(&handle, |conn| {
                    let removed = attachments::prune(conn, attachments::CACHE_LIMIT)?;
                    if !removed.is_empty() {
                        let ids: Vec<String> =
                            removed.iter().map(|(_, attachment)| attachment.clone()).collect();
                        db::attachments::clear_cached(conn, &ids)?;
                    }
                    attachments::backfill_cache_flags(conn)?;
                    Ok(())
                });
                if let Err(error) = result {
                    eprintln!("[attachments] 启动清理失败：{error}");
                }
            });

            // 与 Electron 侧一致：完全自绘标题栏、1280×720 起步、首帧底色 #F3F3F3。
            let win = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("MailDesk")
                .inner_size(1320.0, 840.0)
                .min_inner_size(1280.0, 720.0)
                .decorations(false)
                .background_color(tauri::window::Color(243, 243, 243, 255))
                .initialization_script(include_str!("injected.js"))
                .build()?;

            // 收件箱自动轮询（60 秒一轮，手动同步期间自动跳过）
            sync::watcher::spawn(app.handle().clone());
            // 历史回溯：首屏窗口之外的旧邮件在后台按游标往前补
            sync::backfill::spawn(app.handle().clone());
            // 正文后台链：缺正文的邮件按最近优先在后台补齐
            sync::bodies::spawn(app.handle().clone());
            // IDLE：标准 IMAP 账户秒级感知新邮件（QQ 仍由 60 s 轮询兜底）
            sync::idle::spawn(app.handle().clone());

            // 最大化 / 还原时给前端推 window:state（前端窗口三键依赖它换图标）
            let handle = app.handle().clone();
            win.on_window_event(move |event| {
                if matches!(event, WindowEvent::Resized(_)) {
                    if let Some(window) = handle.get_webview_window("main") {
                        let maximized = window.is_maximized().unwrap_or(false);
                        bridge::emit(&handle, "window:state", &serde_json::json!(maximized));
                    }
                }
            });

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("MailDesk 启动失败");
}
