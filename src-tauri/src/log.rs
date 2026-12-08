use std::fs::{self, OpenOptions};
use std::io::Write;
use std::sync::Mutex;

/// 单个日志文件上限 5 MB，超过时在启动阶段改名为 `main.log.1`（只保留一份备份）。
const MAX_BYTES: u64 = 5 * 1024 * 1024;

static FILE: Mutex<Option<fs::File>> = Mutex::new(None);

pub fn init() {
    let path = crate::env::log_path();
    if let Some(dir) = path.parent() {
        let _ = fs::create_dir_all(dir);
    }
    if let Ok(meta) = fs::metadata(&path) {
        if meta.len() > MAX_BYTES {
            let backup = path.with_file_name("main.log.1");
            let _ = fs::remove_file(&backup);
            let _ = fs::rename(&path, &backup);
        }
    }
    if let Ok(file) = OpenOptions::new().create(true).append(true).open(&path) {
        if let Ok(mut guard) = FILE.lock() {
            *guard = Some(file);
        }
    }
}

pub fn info(message: impl AsRef<str>) {
    write("info", message);
}

pub fn warn(message: impl AsRef<str>) {
    write("warn", message);
}

pub fn error(message: impl AsRef<str>) {
    write("error", message);
}

/// 与 Electron 侧一致的本地时间格式：`2026-12-09 00:17:20.570`。
fn local_stamp() -> String {
    use windows::Win32::System::SystemInformation::GetLocalTime;
    // GetLocalTime 只读系统时间，无副作用
    let time = unsafe { GetLocalTime() };
    format!(
        "{:04}-{:02}-{:02} {:02}:{:02}:{:02}.{:03}",
        time.wYear,
        time.wMonth,
        time.wDay,
        time.wHour,
        time.wMinute,
        time.wSecond,
        time.wMilliseconds
    )
}

fn write(level: &str, message: impl AsRef<str>) {
    let line = format!("[{}] [{level}] {}\n", local_stamp(), message.as_ref());
    if let Ok(mut guard) = FILE.lock() {
        if let Some(file) = guard.as_mut() {
            let _ = file.write_all(line.as_bytes());
        }
    }
}
