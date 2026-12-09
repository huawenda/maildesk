use std::sync::atomic::Ordering;

use tauri::image::Image;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};

use crate::QuitFlag;

/// 托盘图标看的是**任务栏底色**（与 app 主题无关）：深色任务栏用白 M、浅色用深 M。
/// 固定白色图标在浅色任务栏上几乎看不见（用户实测）。
fn icon_for(theme: tauri::Theme) -> tauri::Result<Image<'static>> {
    let bytes: &'static [u8] = match theme {
        tauri::Theme::Light => include_bytes!("../../resources/tray-dark.png"),
        _ => include_bytes!("../../resources/tray.png"),
    };
    Image::from_bytes(bytes)
}

/// 系统主题变化时换图标。
pub fn apply_theme(app: &AppHandle, theme: tauri::Theme) {
    if let Some(tray) = app.tray_by_id("main") {
        if let Ok(icon) = icon_for(theme) {
            let _ = tray.set_icon(Some(icon));
        }
    }
}

/// 托盘：左键显示主窗口，菜单提供「显示 / 立即同步 / 退出」。
/// 关闭窗口默认收进托盘，只有菜单「退出」才真正结束进程。
pub fn init(app: &AppHandle) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "show", "显示主窗口", true, None::<&str>)?;
    let sync = MenuItem::with_id(app, "sync", "立即同步", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &sync, &quit])?;
    // 图标编译期嵌入，dev / 打包都不依赖资源路径
    let theme = app
        .get_webview_window("main")
        .and_then(|window| window.theme().ok())
        .unwrap_or(tauri::Theme::Light);
    let icon = icon_for(theme)?;

    TrayIconBuilder::with_id("main")
        .icon(icon)
        .tooltip("MailDesk")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => show_main(app),
            "sync" => {
                let handle = app.clone();
                std::thread::spawn(move || {
                    let _ = crate::sync::fetch::sync_now(&handle, None);
                });
            }
            "quit" => {
                app.state::<QuitFlag>().0.store(true, Ordering::SeqCst);
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

fn show_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}
