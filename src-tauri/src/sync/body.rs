use mailparse::{DispositionType, MailHeaderMap, ParsedMail};
use tauri::AppHandle;

use crate::db::{self, accounts, folders, messages};
use crate::sync::{connection, mailbox};

/// 整封取回的上限：超过这个尺寸不整封拉（M3 后续改成按 BODYSTRUCTURE 分段）。
const MAX_RAW_BYTES: i64 = 30 * 1024 * 1024;

/// 点开邮件且本地没有正文时调用：SELECT 所在文件夹，按 UID 取整封，解析后落库。
pub fn fetch_body(app: &AppHandle, message_id: &str) -> Result<(), String> {
    let (folder_id, uid, size) = db::with_db(app, |conn| {
        let (folder_id, uid) = messages::locator(conn, message_id)?
            .ok_or_else(|| "not-found: message".to_string())?;
        let size = messages::summary(conn, message_id)?.and_then(|item| item.size);
        Ok((folder_id, uid, size))
    })?;
    if size.unwrap_or(0) > MAX_RAW_BYTES {
        return Err("unsupported: 这封邮件超过 30MB，暂不整封下载正文".to_string());
    }

    let folder = db::with_db(app, |conn| folders::get(conn, &folder_id))?
        .ok_or_else(|| "not-found: folder".to_string())?;
    let account = db::with_db(app, |conn| accounts::get(conn, &folder.account_id))?
        .ok_or_else(|| "not-found: account".to_string())?;
    let password = db::with_db(app, |conn| Ok(accounts::read_password(conn, &account.id)))?
        .ok_or_else(|| "auth: 无法读取该账户的密码，请在设置里重新填写一次".to_string())?;

    let target = connection::target_from(&account);
    let mut session = connection::open(&target, &password)?;
    session
        .select(mailbox::literal(&folder.path))
        .map_err(connection::map_imap_error)?;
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

    let parsed = parse_body(&raw)?;
    db::with_db(app, |conn| {
        messages::set_parsed_body(
            conn,
            message_id,
            &parsed.text,
            parsed.html.as_deref(),
            &parsed.attachments,
        )
    })
}

struct ParsedBody {
    text: String,
    html: Option<String>,
    attachments: Vec<messages::ParsedAttachment>,
}

fn parse_body(raw: &[u8]) -> Result<ParsedBody, String> {
    let mail = mailparse::parse_mail(raw)
        .map_err(|error| format!("internal: 解析邮件失败：{error}"))?;
    let mut parsed = ParsedBody {
        text: String::new(),
        html: None,
        attachments: Vec::new(),
    };
    walk(&mail, &mut parsed);
    if parsed.text.is_empty() && parsed.html.is_none() {
        return Err("unsupported: 这封邮件没有可显示的文本正文".to_string());
    }
    Ok(parsed)
}

fn walk(part: &ParsedMail, out: &mut ParsedBody) {
    let mime = part.ctype.mimetype.to_lowercase();
    let disposition = part.get_content_disposition();
    let filename = disposition
        .params
        .get("filename")
        .cloned()
        .or_else(|| part.ctype.params.get("name").cloned());

    // 明确声明为附件，或带文件名的部分，都按附件记元数据（正文内嵌图暂不展开）
    let is_attachment = matches!(disposition.disposition, DispositionType::Attachment)
        || (filename.is_some() && !mime.starts_with("text/"));
    if is_attachment {
        let size = part.get_body_raw().map(|bytes| bytes.len() as i64).ok();
        out.attachments.push(messages::ParsedAttachment {
            filename,
            mime: Some(mime),
            size,
            content_id: part.headers.get_first_value("Content-ID"),
        });
        return;
    }

    if mime == "text/plain" && out.text.is_empty() {
        if let Ok(text) = part.get_body() {
            out.text = text;
        }
    } else if mime == "text/html" && out.html.is_none() {
        if let Ok(html) = part.get_body() {
            out.html = Some(html);
        }
    }
    for child in &part.subparts {
        walk(child, out);
    }
}

#[cfg(test)]
mod tests {
    use super::parse_body;

    #[test]
    fn parses_plain_html_and_attachment() {
        let raw = b"From: a@b.c\r\nTo: d@e.f\r\nSubject: =?utf-8?B?5rWL6K+V?=\r\n\
MIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=\"B\"\r\n\r\n\
--B\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nhello \xe6\xad\xa3\xe6\x96\x87\r\n\
--B\r\nContent-Type: application/pdf; name=\"a.pdf\"\r\n\
Content-Disposition: attachment; filename=\"a.pdf\"\r\n\
Content-Transfer-Encoding: base64\r\n\r\nJVBERi0xLjQ=\r\n--B--\r\n";
        let parsed = parse_body(raw).expect("解析失败");
        assert!(parsed.text.contains("正文"));
        assert!(parsed.html.is_none());
        assert_eq!(parsed.attachments.len(), 1);
        assert_eq!(parsed.attachments[0].filename.as_deref(), Some("a.pdf"));
        assert_eq!(parsed.attachments[0].mime.as_deref(), Some("application/pdf"));
        assert_eq!(parsed.attachments[0].size, Some(8));
    }

    #[test]
    fn prefers_first_html_part() {
        let raw = b"MIME-Version: 1.0\r\nContent-Type: multipart/alternative; boundary=\"X\"\r\n\r\n\
--X\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<p>hi</p>\r\n--X--\r\n";
        let parsed = parse_body(raw).expect("解析失败");
        assert_eq!(parsed.html.as_deref(), Some("<p>hi</p>"));
        assert!(parsed.attachments.is_empty());
    }
}
