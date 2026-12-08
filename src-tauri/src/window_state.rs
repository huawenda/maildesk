use std::fs;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::WebviewWindow;

#[derive(Serialize, Deserialize, Default)]
struct SavedWindow {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    maximized: bool,
}

/// 拖拽 / 缩放会连续触发事件，落盘节流到 600 ms 一次。
static LAST_SAVE: Mutex<Option<Instant>> = Mutex::new(None);

pub fn restore(window: &WebviewWindow) {
    let Ok(text) = fs::read_to_string(crate::env::window_state_path()) else {
        return;
    };
    let Ok(saved) = serde_json::from_str::<SavedWindow>(&text) else {
        return;
    };
    if saved.width >= 800 && saved.height >= 600 {
        let _ = window.set_size(tauri::PhysicalSize::new(saved.width, saved.height));
        let _ = window.set_position(tauri::PhysicalPosition::new(saved.x, saved.y));
    }
    if saved.maximized {
        let _ = window.maximize();
    }
}

pub fn save(window: &WebviewWindow) {
    if let Ok(mut last) = LAST_SAVE.lock() {
        if last.map(|at| at.elapsed() < Duration::from_millis(600)).unwrap_or(false) {
            return;
        }
        *last = Some(Instant::now());
    }
    let Ok(size) = window.inner_size() else {
        return;
    };
    let position = window.outer_position().ok();
    let saved = SavedWindow {
        x: position.map(|value| value.x).unwrap_or(0),
        y: position.map(|value| value.y).unwrap_or(0),
        width: size.width,
        height: size.height,
        maximized: window.is_maximized().unwrap_or(false),
    };
    if let Ok(text) = serde_json::to_string(&saved) {
        let _ = fs::write(crate::env::window_state_path(), text);
    }
}
