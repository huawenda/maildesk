use std::fs;

use mailparse::{MailHeaderMap, ParsedMail};
use serde_json::json;
use tauri::AppHandle;

use crate::attachments;
use crate::db::{self, accounts, attachments as db_attachments, folders, messages};
use crate::sync::connection;

/// 与正文一致：整封取回的上限，超过暂不下载附件。
const MAX_RAW_BYTES: i64 = 30 * 1024 * 1024;

/// 把单个附件下载到缓存目录（已缓存则直接返回路径），返回缓存文件的绝对路径。
pub fn download_to_cache(
    app: &AppHandle,
    message_id: &str,
    attachment_id: &str,
) -> Result<String, String> {
    let meta = db::with_db(app, |conn| messages::attachment(conn, attachment_id))?
        .ok_or_else(|| "not-found: attachment".to_string())?;
    let target = attachments::cache_path(
        message_id,
        attachment_id,
        meta.filename.as_deref().unwrap_or("附件"),
    );
    if attachments::cached_file(&target) {
        attachments::touch(&target);
        db::with_db(app, |conn| {
            db_attachments::set_cached(conn, attachment_id, messages::now())
        })?;
        return Ok(target.to_string_lossy().to_string());
    }

    let (folder_id, uid, size) = db::with_db(app, |conn| {
        let (folder_id, uid) = messages::locator(conn, message_id)?
            .ok_or_else(|| "not-found: message".to_string())?;
        let size = messages::summary(conn, message_id)?.and_then(|item| item.size);
        Ok((folder_id, uid, size))
    })?;
    if size.unwrap_or(0) > MAX_RAW_BYTES {
        return Err("unsupported: 这封邮件超过 30MB，暂不整封下载附件".to_string());
    }

    let folder = db::with_db(app, |conn| folders::get(conn, &folder_id))?
        .ok_or_else(|| "not-found: folder".to_string())?;
    let account = db::with_db(app, |conn| accounts::get(conn, &folder.account_id))?
        .ok_or_else(|| "not-found: account".to_string())?;
    let password = db::with_db(app, |conn| Ok(accounts::read_password(conn, &account.id)))?
        .ok_or_else(|| "auth: 无法读取该账户的密码，请在设置里重新填写一次".to_string())?;

    let target_conn = connection::target_from(&account);
    let mut session = connection::open(&target_conn, &password)?;
    connection::select_folder(&mut session, &folder.path)?;
    let fetches = session
        .uid_fetch(uid.to_string(), "BODY.PEEK[]")
        .map_err(connection::map_imap_error)?;
    let raw = fetches
        .iter()
        .next()
        .and_then(|fetch| fetch.body())
        .map(|body| body.to_vec())
        .ok_or_else(|| "network: 服务器没有返回这封邮件的内容".to_string())?;
    let _ = session.logout();

    let bytes = extract_attachment(
        &raw,
        meta.filename.as_deref(),
        meta.content_id.as_deref(),
    )?;
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("internal: 创建缓存目录失败：{error}"))?;
    }
    let partial = format!("{}.part", target.display());
    fs::write(&partial, &bytes).map_err(|error| format!("internal: 写入附件失败：{error}"))?;
    fs::rename(&partial, &target).map_err(|error| {
        let _ = fs::remove_file(&partial);
        format!("internal: 保存附件失败：{error}")
    })?;

    db::with_db(app, |conn| {
        db_attachments::set_cached(conn, attachment_id, messages::now())
    })?;
    crate::bridge::emit(
        app,
        "attachments:state",
        &json!({
            "attachmentId": attachment_id,
            "messageId": message_id,
            "status": "cached",
            "source": "manual",
            "path": target.to_string_lossy()
        }),
    );
    Ok(target.to_string_lossy().to_string())
}

/// 按文件名（其次 Content-ID）在整封 MIME 里找到对应附件并解码。
fn extract_attachment(
    raw: &[u8],
    filename: Option<&str>,
    content_id: Option<&str>,
) -> Result<Vec<u8>, String> {
    let mail = mailparse::parse_mail(raw)
        .map_err(|error| format!("internal: 解析邮件失败：{error}"))?;
    let mut found: Option<Vec<u8>> = None;
    walk(&mail, filename, content_id, &mut found);
    found.ok_or_else(|| "not-found: 邮件里找不到这个附件".to_string())
}

fn walk(
    part: &ParsedMail,
    filename: Option<&str>,
    content_id: Option<&str>,
    found: &mut Option<Vec<u8>>,
) {
    if found.is_some() {
        return;
    }
    let disposition = part.get_content_disposition();
    let name = disposition
        .params
        .get("filename")
        .cloned()
        .or_else(|| part.ctype.params.get("name").cloned());
    let cid = part
        .headers
        .get_first_value("Content-ID")
        .map(|value| value.trim_matches(|c| c == '<' || c == '>').to_string());

    let by_name = matches!((filename, name.as_deref()), (Some(want), Some(got)) if want == got);
    let by_cid = matches!(
        (content_id.map(|value| value.trim_matches(|c| c == '<' || c == '>')), cid.as_deref()),
        (Some(want), Some(got)) if want == got
    );
    if by_name || by_cid {
        if let Ok(bytes) = part.get_body_raw() {
            *found = Some(bytes);
        }
        return;
    }
    for child in &part.subparts {
        walk(child, filename, content_id, found);
    }
}

#[cfg(test)]
mod tests {
    use super::extract_attachment;

    #[test]
    fn finds_attachment_by_filename() {
        let raw = b"MIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=\"B\"\r\n\r\n\
--B\r\nContent-Type: text/plain\r\n\r\nbody\r\n\
--B\r\nContent-Type: application/pdf; name=\"a.pdf\"\r\n\
Content-Disposition: attachment; filename=\"a.pdf\"\r\n\
Content-Transfer-Encoding: base64\r\n\r\nJVBERi0xLjQ=\r\n--B--\r\n";
        let bytes = extract_attachment(raw, Some("a.pdf"), None).expect("未找到附件");
        assert_eq!(bytes, b"%PDF-1.4".to_vec());
    }
}
