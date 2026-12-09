#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod attachments;
mod attachments_export;
mod bridge;
mod db;
mod env;
mod ipc;
mod log;
mod net;
mod security;
mod startup;
mod sync;
mod tray;
mod window_state;

use std::sync::atomic::AtomicBool;
use std::sync::atomic::Ordering;
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};

/// 只有托盘「退出」置 true；否则关窗只是收进托盘。
pub struct QuitFlag(pub AtomicBool);

fn main() {
    log::init();
    log::info("MailDesk 启动");
    startup::mark("进程启动");
    tauri::Builder::default()
        // 单实例插件必须第一个注册：第二个实例启动时唤起已有窗口并自行退出
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .manage(QuitFlag(AtomicBool::new(false)))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .manage(ipc::SyncStatusState::new())
        .manage(ipc::ScheduleState::new())
        .manage(sync::session::Sessions::default())
        .manage(sync::download_session::DownloadSessions::default())
        .manage(sync::body_session::BodySessions::default())
        .manage(sync::download::DownloadManager::default())
        .manage(sync::prefetch::PrefetchState::default())
        .invoke_handler(tauri::generate_handler![ipc::ipc_request])
        .setup(|app| {
            // 数据目录复用 %APPDATA%\maildesk：老库直接可见，不需要重新登录
            app.manage(db::open().map_err(std::io::Error::other)?);
            startup::mark("数据库就绪");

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
                .on_page_load(|_window, payload| {
                    use tauri::webview::PageLoadEvent;
                    match payload.event() {
                        PageLoadEvent::Started => startup::mark_once("页面开始加载"),
                        PageLoadEvent::Finished => startup::mark_once("页面加载完成"),
                    }
                })
                .build()?;
            startup::mark("窗口创建完成");
            window_state::restore(&win);
            tray::init(app.handle())?;

            // 收件箱自动轮询（60 秒一轮，手动同步期间自动跳过）
            sync::watcher::spawn(app.handle().clone());
            // 历史回溯：首屏窗口之外的旧邮件在后台按游标往前补
            sync::backfill::spawn(app.handle().clone());
            // 正文后台链：缺正文的邮件按最近优先在后台补齐
            sync::bodies::spawn(app.handle().clone());
            // 新邮件附件预取：正文落库后按设置静默下载（可关、单附件有上限）
            sync::prefetch::spawn(app.handle().clone());
            // IDLE：标准 IMAP 账户秒级感知新邮件（QQ 仍由 60 s 轮询兜底）
            sync::idle::spawn(app.handle().clone());

            // 最大化 / 还原时给前端推 window:state；顺便记忆窗口位置与尺寸。
            // 关窗默认收进托盘，只有托盘「退出」才真正结束进程。
            let handle = app.handle().clone();
            win.on_window_event(move |event| match event {
                WindowEvent::Resized(_) => {
                    if let Some(window) = handle.get_webview_window("main") {
                        let maximized = window.is_maximized().unwrap_or(false);
                        bridge::emit(&handle, "window:state", &serde_json::json!(maximized));
                        window_state::save(&window);
                    }
                }
                WindowEvent::Moved(_) => {
                    if let Some(window) = handle.get_webview_window("main") {
                        window_state::save(&window);
                    }
                }
                // 系统主题变化：浅色任务栏换深色 M，深色任务栏换白色 M
                WindowEvent::ThemeChanged(theme) => tray::apply_theme(&handle, *theme),
                WindowEvent::CloseRequested { api, .. } => {
                    if !handle.state::<QuitFlag>().0.load(Ordering::SeqCst) {
                        api.prevent_close();
                        if let Some(window) = handle.get_webview_window("main") {
                            let _ = window.hide();
                        }
                    }
                }
                _ => {}
            });

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("MailDesk 启动失败");
}
