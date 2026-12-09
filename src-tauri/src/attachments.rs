use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use rusqlite::Connection;

use crate::db;
use crate::env;

/// 与 Electron 侧一致：缓存上限 1 GB，超出按 mtime 从旧到新删。
pub const CACHE_LIMIT: u64 = 1024 * 1024 * 1024;

/// 目录：`<APPDATA>/maildesk/attachments/<messageId>/<attachmentId>/<原文件名>`
/// 每封邮件一个目录、每个附件一个子目录：原文件名原样保留，同名附件不互相覆盖。
pub fn cache_root() -> PathBuf {
    env::attachments_dir()
}

/// 文件名里不能出现路径分隔符与 Windows 保留字符，否则写盘会失败。
pub fn safe_filename(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| match c {
            '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            control if control.is_control() => '_',
            other => other,
        })
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        "附件".to_string()
    } else {
        trimmed.chars().take(180).collect()
    }
}

/// 有些邮件（尤其转发/网关重打包）的 part 没有 Content-Type，mailparse 会给出
/// `application/octet-stream`。按扩展名兜底，图片预览与图标才不会被误判。
pub fn infer_mime(filename: Option<&str>) -> Option<&'static str> {
    let extension = filename?
        .rsplit_once('.')
        .map(|(_, ext)| ext.to_ascii_lowercase())?;
    let mime = match extension.as_str() {
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "svg" => "image/svg+xml",
        "pdf" => "application/pdf",
        "zip" => "application/zip",
        "rar" => "application/vnd.rar",
        "7z" => "application/x-7z-compressed",
        "gz" => "application/gzip",
        "doc" => "application/msword",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xls" => "application/vnd.ms-excel",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "ppt" => "application/vnd.ms-powerpoint",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "txt" => "text/plain",
        "html" | "htm" => "text/html",
        "mp4" => "video/mp4",
        "mov" => "video/quicktime",
        "mkv" => "video/x-matroska",
        "mp3" => "audio/mpeg",
        "eml" => "message/rfc822",
        "ics" => "text/calendar",
        _ => return None,
    };
    Some(mime)
}

pub fn cache_path(message_id: &str, attachment_id: &str, filename: &str) -> PathBuf {
    cache_root()
        .join(message_id)
        .join(attachment_id)
        .join(safe_filename(filename))
}

/// 缓存文件是否可用（存在且非空；中断留下的半截文件不算）。
pub fn cached_file(path: &Path) -> bool {
    fs::metadata(path)
        .map(|info| info.is_file() && info.len() > 0)
        .unwrap_or(false)
}

/// 命中缓存时摸一下 mtime，LRU 清理才不会把常用的附件删掉。
pub fn touch(path: &Path) {
    if let Ok(file) = fs::OpenOptions::new().write(true).open(path) {
        let _ = file.set_modified(SystemTime::now());
    }
}

/// 删掉单个附件的缓存目录（附件管理页「删除本地副本」）：不碰用户另存的副本。
pub fn remove_attachment_cache(message_id: &str, attachment_id: &str) {
    if message_id.is_empty() || attachment_id.is_empty() {
        return;
    }
    let _ = fs::remove_dir_all(cache_root().join(message_id).join(attachment_id));
}

/// 删掉一封邮件的全部附件缓存（删邮件 / 删文件夹 / 换 UID 重拉时调用）。
#[allow(dead_code)] // M3 的删除/重拉路径会用到
pub fn drop_message_cache(message_id: &str) {
    if message_id.is_empty() {
        return;
    }
    let _ = fs::remove_dir_all(cache_root().join(message_id));
}

struct CacheEntry {
    path: PathBuf,
    size: u64,
    mtime: SystemTime,
    message_id: String,
    attachment_id: String,
}

fn collect_entries() -> Vec<CacheEntry> {
    let mut entries = Vec::new();
    let Ok(messages) = fs::read_dir(cache_root()) else {
        return entries;
    };
    for message in messages.flatten() {
        let message_id = message.file_name().to_string_lossy().to_string();
        let Ok(attachments) = fs::read_dir(message.path()) else {
            continue;
        };
        for attachment in attachments.flatten() {
            let attachment_id = attachment.file_name().to_string_lossy().to_string();
            let Ok(files) = fs::read_dir(attachment.path()) else {
                continue;
            };
            for file in files.flatten() {
                let path = file.path();
                let Ok(info) = file.metadata() else {
                    continue;
                };
                if !info.is_file() {
                    continue;
                }
                entries.push(CacheEntry {
                    path,
                    size: info.len(),
                    mtime: info.modified().unwrap_or(SystemTime::UNIX_EPOCH),
                    message_id: message_id.clone(),
                    attachment_id: attachment_id.clone(),
                });
            }
        }
    }
    entries
}

/// 超上限就按 mtime 从旧到新删；已归档邮件的附件是唯一副本，不参与 LRU 也不计入上限。
/// 返回被删掉的 (messageId, attachmentId)，调用方据此清 `attachment.cached_at`。
pub fn prune(conn: &Connection, limit: u64) -> Result<Vec<(String, String)>, String> {
    let entries = collect_entries();
    if entries.is_empty() {
        return Ok(Vec::new());
    }
    let message_ids: Vec<String> = entries
        .iter()
        .map(|entry| entry.message_id.clone())
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    // 库还没打开这类极端情况：这一轮不保护，下一轮再按标记来
    let archived = db::messages::archived_message_ids(conn, &message_ids).unwrap_or_default();
    let mut live: Vec<CacheEntry> = entries
        .into_iter()
        .filter(|entry| !archived.contains(&entry.message_id))
        .collect();
    let mut total: u64 = live.iter().map(|entry| entry.size).sum();
    if total <= limit {
        return Ok(Vec::new());
    }
    live.sort_by_key(|entry| entry.mtime);
    let mut removed = Vec::new();
    for entry in live {
        if total <= limit {
            break;
        }
        if fs::remove_file(&entry.path).is_ok() {
            total = total.saturating_sub(entry.size);
        }
        removed.push((entry.message_id, entry.attachment_id));
    }
    Ok(removed)
}

/// 迁移 v11 之前缓存的附件没有 `cached_at`：启动时补扫一次（只跑一遍）。
pub fn backfill_cache_flags(conn: &Connection) -> Result<usize, String> {
    if db::attachments::is_cache_backfilled(conn) {
        return Ok(0);
    }
    let rows = db::attachments::without_cache_flag(conn)?;
    let mut repaired = 0;
    for row in rows {
        let path = cache_path(
            &row.message_id,
            &row.id,
            row.filename.as_deref().unwrap_or("附件"),
        );
        if cached_file(&path) {
            db::attachments::set_cached(conn, &row.id, db::messages::now())?;
            repaired += 1;
        }
    }
    db::attachments::mark_cache_backfilled(conn)?;
    Ok(repaired)
}
