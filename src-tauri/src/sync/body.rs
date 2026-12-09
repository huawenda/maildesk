use mailparse::{DispositionType, MailHeaderMap, ParsedMail};
use tauri::AppHandle;

use crate::db::{self, accounts, folders, messages};
use crate::sync::connection;

/// 整封取回的上限：超过这个尺寸不整封拉（M3 后续改成按 BODYSTRUCTURE 分段）。
const MAX_RAW_BYTES: i64 = 30 * 1024 * 1024;

type ImapSession = imap::Session<native_tls::TlsStream<std::net::TcpStream>>;

/// 后台正文链用：同一文件夹只登录一次，批量取多封正文。
/// 逐封新建连接会被 QQ 当成高频登录限流（正文进度卡在 0 / N 的根因）。
/// 返回（成功写入数, 失败说明）。
pub fn fetch_bodies(app: &AppHandle, ids: &[String]) -> (usize, Vec<String>) {
    use std::collections::HashMap;
    let mut grouped: HashMap<(String, String), Vec<(String, i64)>> = HashMap::new();
    for id in ids {
        if let Ok(Some((folder_id, uid))) = db::with_db(app, |conn| messages::locator(conn, id)) {
            if let Ok(Some(folder)) = db::with_db(app, |conn| folders::get(conn, &folder_id)) {
                if folder.local {
                    continue;
                }
                grouped
                    .entry((folder.account_id.clone(), folder.id.clone()))
                    .or_default()
                    .push((id.clone(), uid));
            }
        }
    }
    // 先拆成单封任务，再按 worker 轮转——同一个文件夹也可以多连接并行（慢链路的关键）
    let mut tasks: Vec<(String, String, String, i64)> = Vec::new();
    for ((account_id, folder_id), items) in grouped {
        let Ok(Some(folder)) = db::with_db(app, |conn| folders::get(conn, &folder_id)) else {
            continue;
        };
        for (id, uid) in items {
            tasks.push((account_id.clone(), folder.path.clone(), id, uid));
        }
    }
    if tasks.is_empty() {
        return (0, Vec::new());
    }

    let concurrency = db::with_db(app, |conn| Ok(crate::db::settings::body_concurrency(conn)))
        .unwrap_or(1)
        .clamp(1, 6) as usize;
    let workers = concurrency.min(tasks.len());
    let mut ok = 0usize;
    let mut errors: Vec<String> = Vec::new();
    if workers <= 1 {
        for (account_id, path, items) in group_tasks(tasks) {
            let (local_ok, local_errors) = process_group(app, 0, &account_id, &path, &items);
            ok += local_ok;
            errors.extend(local_errors);
        }
        return (ok, errors);
    }

    let mut buckets: Vec<Vec<(String, String, String, i64)>> =
        (0..workers).map(|_| Vec::new()).collect();
    for (index, task) in tasks.into_iter().enumerate() {
        buckets[index % workers].push(task);
    }
    let mut handles = Vec::new();
    for (index, bucket) in buckets.into_iter().enumerate() {
        if bucket.is_empty() {
            continue;
        }
        let handle = app.clone();
        handles.push(std::thread::spawn(move || {
            let mut ok = 0usize;
            let mut errors: Vec<String> = Vec::new();
            for (account_id, path, items) in group_tasks(bucket) {
                let (local_ok, local_errors) = process_group(&handle, index, &account_id, &path, &items);
                ok += local_ok;
                errors.extend(local_errors);
            }
            (ok, errors)
        }));
    }
    for handle in handles {
        match handle.join() {
            Ok((local_ok, local_errors)) => {
                ok += local_ok;
                errors.extend(local_errors);
            }
            Err(_) => errors.push("正文 worker 异常退出".to_string()),
        }
    }
    (ok, errors)
}

/// 把单封任务按 (账户, 文件夹) 归并，供一个 worker 顺序 SELECT 并取回。
fn group_tasks(
    tasks: Vec<(String, String, String, i64)>,
) -> Vec<(String, String, Vec<(String, i64)>)> {
    use std::collections::BTreeMap;
    let mut map: BTreeMap<(String, String), Vec<(String, i64)>> = BTreeMap::new();
    for (account_id, path, id, uid) in tasks {
        map.entry((account_id, path)).or_default().push((id, uid));
    }
    map.into_iter()
        .map(|((account_id, path), items)| (account_id, path, items))
        .collect()
}

/// 处理一个文件夹的一小组邮件：同一批最多 8 封合并成一条 FETCH。
fn process_group(
    app: &AppHandle,
    worker: usize,
    account_id: &str,
    folder_path: &str,
    items: &[(String, i64)],
) -> (usize, Vec<String>) {
    let run = |session: &mut ImapSession| -> Result<(usize, Vec<String>), String> {
        connection::select_folder(session, folder_path)?;
        let mut local_ok = 0usize;
        let mut local_errors: Vec<String> = Vec::new();
        // 一批最多 8 封合并成一条 FETCH：同一会话里少发十几倍命令
        for chunk in items.chunks(8) {
            let set = chunk
                .iter()
                .map(|(_, uid)| uid.to_string())
                .collect::<Vec<_>>()
                .join(",");
            let fetched = session.uid_fetch(&set, "BODY.PEEK[]");
            match fetched {
                Ok(fetches) => {
                    let mut hit: std::collections::HashSet<i64> = std::collections::HashSet::new();
                    for fetch in fetches.iter() {
                        let Some(uid) = fetch.uid else { continue };
                        hit.insert(uid as i64);
                        let Some((id, _)) = chunk.iter().find(|(_, value)| *value == uid as i64) else {
                            continue;
                        };
                        match fetch.body() {
                            Some(body) => match parse_body(body) {
                                Ok(parsed) => {
                                    if db::with_db(app, |conn| {
                                        messages::set_parsed_body(
                                            conn,
                                            id,
                                            &parsed.text,
                                            parsed.html.as_deref(),
                                            &parsed.attachments,
                                        )
                                    })
                                    .is_ok()
                                    {
                                        crate::sync::prefetch::body_saved(app, id);
                                        local_ok += 1;
                                    }
                                }
                                Err(error) => {
                                    local_errors.push(format!("{folder_path}#{uid}: {error}"))
                                }
                            },
                            None => local_errors
                                .push(format!("{folder_path}#{uid}: 服务器没有返回这封邮件的内容")),
                        }
                    }
                    for (_, uid) in chunk {
                        if !hit.contains(uid) {
                            local_errors
                                .push(format!("{folder_path}#{uid}: 合并 FETCH 未返回"));
                        }
                    }
                }
                Err(_) => {
                    // 合并失败退回逐封，至少保证能补齐
                    for (id, uid) in chunk {
                        match fetch_one(app, session, id, *uid) {
                            Ok(()) => local_ok += 1,
                            Err(error) => {
                                local_errors.push(format!("{folder_path}#{uid}: {error}"))
                            }
                        }
                    }
                }
            }
        }
        Ok((local_ok, local_errors))
    };
    let result = if worker == 0 {
        crate::sync::session::with_session(app, account_id, run)
    } else {
        crate::sync::body_session::with_session(app, account_id, worker, run)
    };
    match result {
        Ok(value) => value,
        Err(error) => (0, vec![format!("{folder_path}: {error}")]),
    }
}

fn fetch_one(
    app: &AppHandle,
    session: &mut ImapSession,
    message_id: &str,
    uid: i64,
) -> Result<(), String> {
    let fetches = session
        .uid_fetch(uid.to_string(), "BODY.PEEK[]")
        .map_err(connection::map_imap_error)?;
    let raw = fetches
        .iter()
        .next()
        .and_then(|fetch| fetch.body())
        .map(|body| body.to_vec())
        .ok_or_else(|| "network: 服务器没有返回这封邮件的内容".to_string())?;
    let parsed = parse_body(&raw)?;
    db::with_db(app, |conn| {
        messages::set_parsed_body(
            conn,
            message_id,
            &parsed.text,
            parsed.html.as_deref(),
            &parsed.attachments,
        )
    })?;
    crate::sync::prefetch::body_saved(app, message_id);
    Ok(())
}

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

    let parsed = parse_body(&raw)?;
    db::with_db(app, |conn| {
        messages::set_parsed_body(
            conn,
            message_id,
            &parsed.text,
            parsed.html.as_deref(),
            &parsed.attachments,
        )
    })?;
    crate::sync::prefetch::body_saved(app, message_id);
    Ok(())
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
    let mut mime = part.ctype.mimetype.to_lowercase();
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
        // part 没写 Content-Type 时 mailparse 给 octet-stream：按扩展名兜底
        if mime == "application/octet-stream" {
            if let Some(inferred) = crate::attachments::infer_mime(filename.as_deref()) {
                mime = inferred.to_string();
            }
        }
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
