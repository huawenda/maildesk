use std::time::Duration;

use tauri::{AppHandle, Manager};

use crate::db::messages;

/// 收件箱轮询：启动 5 秒后先跑一轮，之后每 60 秒一次。
/// 手动同步（connecting / syncing）期间跳过，避免两条链路同时开连接。
pub fn spawn(app: AppHandle) {
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(5));
        let mut round = 0u64;
        loop {
            // 同步面板的「轮询 / 对账」倒计时：每轮写入下一次计划时刻
            set_schedule(&app, None);
            if !busy(&app) {
                // 每 15 轮（约 15 分钟）做一次全部启用文件夹的增量同步，
                // 其余轮次只刷新收件箱：既保证其它箱子不过期，又不频繁触网。
                let full = round > 0 && round % 15 == 0;
                // IDLE 刚触发过同步就不再重复登录（45 秒内算新鲜）
                if full || !inbox_recently_synced(&app) {
                    let outcome = if full {
                        crate::sync::fetch::sync_now(&app, None)
                    } else {
                        crate::sync::fetch::sync_inbox(&app)
                    };
                    match outcome {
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
                    set_schedule(&app, Some(180_000));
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

fn inbox_recently_synced(app: &AppHandle) -> bool {
    let Ok(rows) = crate::db::with_db(app, |conn| crate::db::folders::list(conn, None)) else {
        return false;
    };
    let Some(inbox) = rows
        .iter()
        .find(|folder| folder.role.as_deref() == Some("inbox"))
    else {
        return false;
    };
    let Some(state) = app.try_state::<crate::ipc::ScheduleState>() else {
        return false;
    };
    let Ok(map) = state.folder_sync_at.lock() else {
        return false;
    };
    map.get(&inbox.id)
        .map(|at| messages::now() - *at < 45_000)
        .unwrap_or(false)
}

fn set_schedule(app: &AppHandle, reconcile_in: Option<i64>) {
    let Some(state) = app.try_state::<crate::ipc::ScheduleState>() else {
        return;
    };
    if let Ok(mut guard) = state.next_poll_at.lock() {
        *guard = Some(messages::now() + 60_000);
    }
    if let Some(ms) = reconcile_in {
        if let Ok(mut guard) = state.next_reconcile_at.lock() {
            *guard = Some(messages::now() + ms);
        }
    }
}

pub(crate) fn busy(app: &AppHandle) -> bool {
    let Some(state) = app.try_state::<crate::ipc::SyncStatusState>() else {
        return false;
    };
    let guard = state.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    matches!(
        guard.get("state").and_then(|value| value.as_str()),
        Some("connecting") | Some("syncing")
    )
}
