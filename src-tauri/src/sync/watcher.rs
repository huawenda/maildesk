use std::time::Duration;

use tauri::{AppHandle, Manager};

/// 收件箱轮询：启动 5 秒后先跑一轮，之后每 60 秒一次。
/// 手动同步（connecting / syncing）期间跳过，避免两条链路同时开连接。
pub fn spawn(app: AppHandle) {
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(5));
        loop {
            if !busy(&app) {
                match crate::sync::fetch::sync_inbox(&app) {
                    Ok(added) => {
                        #[cfg(debug_assertions)]
                        eprintln!("[watch] 收件箱轮询完成：{added}");
                    }
                    Err(error) => {
                        #[cfg(debug_assertions)]
                        eprintln!("[watch] 收件箱轮询失败：{error}");
                    }
                }
            }
            std::thread::sleep(Duration::from_secs(60));
        }
    });
}

fn busy(app: &AppHandle) -> bool {
    let Some(state) = app.try_state::<crate::ipc::SyncStatusState>() else {
        return false;
    };
    let Ok(guard) = state.0.lock() else {
        return false;
    };
    matches!(
        guard.get("state").and_then(|value| value.as_str()),
        Some("connecting") | Some("syncing")
    )
}
