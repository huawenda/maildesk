use std::time::Duration;

use tauri::{AppHandle, Manager};

/// 收件箱轮询：启动 5 秒后先跑一轮，之后每 60 秒一次。
/// 手动同步（connecting / syncing）期间跳过，避免两条链路同时开连接。
pub fn spawn(app: AppHandle) {
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(5));
        let mut round = 0u64;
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
                // 每 3 分钟做一次对账（服务器侧删除 / 已读 / 星标对齐到本地）
                if round % 3 == 0 {
                    match crate::sync::reconcile::reconcile_inbox(&app) {
                        Ok(result) => {
                            #[cfg(debug_assertions)]
                            eprintln!("[watch] 对账完成：{result}");
                        }
                        Err(error) => {
                            #[cfg(debug_assertions)]
                            eprintln!("[watch] 对账失败：{error}");
                        }
                    }
                }
                // 自动归档每 6 小时检查一次（规则关闭或距上次不足 1 小时会在里面跳过）
                if round > 0 && round % 360 == 0 {
                    crate::sync::archive::maybe_run_on_timer(&app);
                }
            }
            round += 1;
            std::thread::sleep(Duration::from_secs(60));
        }
    });
}

pub(crate) fn busy(app: &AppHandle) -> bool {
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
