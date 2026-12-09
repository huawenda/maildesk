use std::fs;
use std::path::PathBuf;

use base64::Engine as _;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;

use crate::attachments;
use crate::db::{self, attachments as db_attachments, folders, messages};

/// 批量保存时单张图片预览要读进内存，上限与渲染层提示保持一致。
const PREVIEW_MAX_BYTES: u64 = 8 * 1024 * 1024;

fn attachment_meta(app: &AppHandle, attachment_id: &str) -> Result<messages::Attachment, String> {
    db::with_db(app, |conn| messages::attachment(conn, attachment_id))?
        .ok_or_else(|| "not-found: attachment".to_string())
}

fn cached_path(
    message_id: &str,
    attachment_id: &str,
    filename: Option<&str>,
) -> PathBuf {
    attachments::cache_path(message_id, attachment_id, filename.unwrap_or("附件"))
}

/// 打开附件：缓存文件就是最终文件，直接交给系统默认程序。
/// 数据库锁只包住元数据读取——下载与调用外部程序都不占锁。
pub fn open(app: &AppHandle, message_id: &str, attachment_id: &str) -> Result<Value, String> {
    let meta = attachment_meta(app, attachment_id)?;
    let path = cached_path(message_id, attachment_id, meta.filename.as_deref());
    if !attachments::cached_file(&path) {
        crate::sync::attachment::download_to_cache(app, message_id, attachment_id)?;
    }
    attachments::touch(&path);
    use tauri_plugin_opener::OpenerExt;
    app.opener()
        .open_path(path.to_string_lossy().to_string(), None::<&str>)
        .map_err(|e| format!("internal: {e}"))?;
    Ok(json!({ "ok": true, "path": path.to_string_lossy() }))
}

/// 图片附件内联预览：未缓存时先下载，再以 data URL 返回。
pub fn preview(
    app: &AppHandle,
    message_id: &str,
    attachment_id: &str,
) -> Result<Value, String> {
    let meta = attachment_meta(app, attachment_id)?;
    // 老数据可能把图片记成 octet-stream：按扩展名兜底，否则预览会被误拒
    let mime = meta
        .mime
        .as_deref()
        .filter(|value| !value.eq_ignore_ascii_case("application/octet-stream"))
        .map(str::to_string)
        .or_else(|| {
            attachments::infer_mime(meta.filename.as_deref()).map(str::to_string)
        })
        .unwrap_or_default();
    if !mime.starts_with("image/") {
        return Ok(json!({ "ok": false, "error": "unsupported: 只有图片可以预览" }));
    }
    if meta.size.unwrap_or(0) as u64 > PREVIEW_MAX_BYTES {
        return Ok(json!({ "ok": false, "error": "unsupported: 图片超过 8MB" }));
    }
    let path = cached_path(message_id, attachment_id, meta.filename.as_deref());
    if !attachments::cached_file(&path) {
        if let Err(error) = crate::sync::attachment::download_to_cache(app, message_id, attachment_id) {
            return Ok(json!({ "ok": false, "error": error }));
        }
    }
    let bytes = fs::read(&path).map_err(|e| format!("internal: 读取附件失败：{e}"))?;
    if bytes.len() as u64 > PREVIEW_MAX_BYTES {
        return Ok(json!({ "ok": false, "error": "unsupported: 图片超过 8MB" }));
    }
    let data_url = format!(
        "data:{mime};base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&bytes)
    );
    Ok(json!({
        "ok": true,
        "dataUrl": data_url,
        "mime": mime,
        "name": meta.filename.unwrap_or_else(|| "附件".to_string())
    }))
}

/// 附件管理页：定位本地文件（优先用户保存路径，其次缓存）。
pub fn locate(
    app: &AppHandle,
    message_id: &str,
    attachment_id: &str,
    action: &str,
) -> Result<Value, String> {
    let meta = attachment_meta(app, attachment_id)?;
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(local) = &meta.local_path {
        candidates.push(PathBuf::from(local));
    }
    candidates.push(cached_path(message_id, attachment_id, meta.filename.as_deref()));
    for path in candidates {
        if !path.exists() {
            continue;
        }
        if action == "copy" {
            use tauri_plugin_clipboard_manager::ClipboardExt;
            app.clipboard()
                .write_text(path.to_string_lossy().to_string())
                .map_err(|e| format!("internal: {e}"))?;
        } else {
            use tauri_plugin_opener::OpenerExt;
            app.opener()
                .reveal_item_in_dir(&path)
                .map_err(|e| format!("internal: {e}"))?;
        }
        return Ok(json!({ "ok": true, "path": path.to_string_lossy() }));
    }
    Ok(json!({ "ok": false }))
}

/// 附件管理页：删除本地副本（缓存目录），状态回到「未下载」；用户另存的文件保留。
pub fn delete(app: &AppHandle, message_id: &str, attachment_id: &str) -> Result<Value, String> {
    let (local, archived) = db::with_db(app, |conn| {
        messages::attachment(conn, attachment_id)?
            .ok_or_else(|| "not-found: attachment".to_string())?;
        let (folder_id, _uid) =
            messages::locator(conn, message_id)?.ok_or_else(|| "not-found: message".to_string())?;
        let local = folders::get(conn, &folder_id)?
            .map(|folder| folder.local)
            .unwrap_or(false);
        let archived = messages::is_archived(conn, message_id)?;
        Ok((local, archived))
    })?;
    // 本地账户与已归档邮件的附件只剩本地这一份（服务器副本已删），删掉就真的没了
    if local || archived {
        return Ok(json!({
            "ok": false,
            "error": "unsupported: 本地或归档邮件的附件是唯一副本，不能删除"
        }));
    }
    attachments::remove_attachment_cache(message_id, attachment_id);
    db::with_db(app, |conn| {
        db_attachments::clear_local_state(conn, attachment_id)
    })?;
    Ok(json!({ "ok": true }))
}

/// 保存单个附件：选路径 + 本地拷贝（缓存命中时是秒落盘）。
/// 文件对话框与网络下载都在数据库锁外执行。
pub fn save(
    app: &AppHandle,
    message_id: &str,
    attachment_id: &str,
) -> Result<Value, String> {
    let meta = attachment_meta(app, attachment_id)?;
    let filename = attachments::safe_filename(meta.filename.as_deref().unwrap_or("附件"));
    let source = cached_path(message_id, attachment_id, meta.filename.as_deref());
    if !attachments::cached_file(&source) {
        if let Err(error) = crate::sync::attachment::download_to_cache(app, message_id, attachment_id) {
            return Ok(json!({ "saved": false, "error": error }));
        }
    }
    let default_dir = app.path().download_dir().ok();
    let mut builder = app.dialog().file().set_title("保存附件");
    if let Some(dir) = default_dir {
        builder = builder.set_directory(dir);
    }
    builder = builder.set_file_name(filename);
    let Some(picked) = builder.blocking_save_file() else {
        return Ok(json!({ "saved": false }));
    };
    let target = picked
        .into_path()
        .map_err(|e| format!("internal: {e}"))?;
    fs::copy(&source, &target).map_err(|e| format!("internal: 保存附件失败：{e}"))?;
    db::with_db(app, |conn| {
        db_attachments::set_cached(conn, attachment_id, messages::now())?;
        messages::set_attachment_path(conn, attachment_id, &target.to_string_lossy())
    })?;
    Ok(json!({ "saved": true, "path": target.to_string_lossy() }))
}

/// 批量保存：选目录，逐个落盘（未缓存时先下载）。
pub fn save_all(app: &AppHandle, message_id: &str) -> Result<Value, String> {
    let detail = db::with_db(app, |conn| messages::get(conn, message_id))?;
    if detail.attachments.is_empty() {
        return Ok(json!({ "saved": 0 }));
    }
    let Some(picked) = app
        .dialog()
        .file()
        .set_title("选择保存附件的文件夹")
        .blocking_pick_folder()
    else {
        return Ok(json!({ "saved": 0 }));
    };
    let dir = picked
        .into_path()
        .map_err(|e| format!("internal: {e}"))?;
    fs::create_dir_all(&dir).map_err(|e| format!("internal: 创建目录失败：{e}"))?;
    let mut saved = 0;
    for item in &detail.attachments {
        let source = cached_path(message_id, &item.id, item.filename.as_deref());
        if !attachments::cached_file(&source) {
            if crate::sync::attachment::download_to_cache(app, message_id, &item.id).is_err() {
                continue;
            }
        }
        let name = attachments::safe_filename(item.filename.as_deref().unwrap_or("附件"));
        let target = unique_path(&dir, &name);
        if fs::copy(&source, &target).is_err() {
            continue;
        }
        let written = db::with_db(app, |conn| {
            db_attachments::set_cached(conn, &item.id, messages::now())?;
            messages::set_attachment_path(conn, &item.id, &target.to_string_lossy())
        });
        if written.is_err() {
            continue;
        }
        saved += 1;
    }
    Ok(json!({ "saved": saved, "dir": dir.to_string_lossy() }))
}

/// 同目录重名时追加 (1)(2)…，不覆盖用户已有文件。
fn unique_path(dir: &PathBuf, name: &str) -> PathBuf {
    let mut candidate = dir.join(name);
    if !candidate.exists() {
        return candidate;
    }
    let (stem, ext) = match name.rfind('.') {
        Some(index) if index > 0 => (&name[..index], &name[index..]),
        _ => (name, ""),
    };
    let mut counter = 1;
    while candidate.exists() {
        candidate = dir.join(format!("{stem} ({counter}){ext}"));
        counter += 1;
    }
    candidate
}
