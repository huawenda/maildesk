use std::path::PathBuf;

/// 数据目录必须复用现有 Electron 路径（`%APPDATA%\maildesk`）。
/// 不能依赖 Tauri 的 `app_data_dir()`：它按 bundle identifier 生成新目录，
/// 直接用它会出现「升级后账户 / 邮件全没了」的假象（见 docs/tauri/README.md §4）。
pub fn app_data_dir() -> PathBuf {
    let base = std::env::var_os("APPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));
    base.join("maildesk")
}

pub fn db_path() -> PathBuf {
    app_data_dir().join("maildesk.db")
}

pub fn attachments_dir() -> PathBuf {
    app_data_dir().join("attachments")
}

pub fn log_path() -> PathBuf {
    app_data_dir().join("logs").join("main.log")
}

pub fn window_state_path() -> PathBuf {
    app_data_dir().join("window-state.json")
}
