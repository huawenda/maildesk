#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bridge;
// M1 起才会用到（数据库 / 附件目录 / 窗口状态路径），M0 先把路径规则立住
#[allow(dead_code)]
mod env;
mod ipc;

use tauri::{Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .manage(ipc::SettingsState::new())
        .invoke_handler(tauri::generate_handler![ipc::ipc_request])
        .setup(|app| {
            // 与 Electron 侧一致：完全自绘标题栏、1280×720 起步、首帧底色 #F3F3F3。
            let win = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("MailDesk")
                .inner_size(1320.0, 840.0)
                .min_inner_size(1280.0, 720.0)
                .decorations(false)
                .background_color(tauri::window::Color(243, 243, 243, 255))
                .initialization_script(include_str!("injected.js"))
                .build()?;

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
