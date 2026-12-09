use std::fs;

use imap_proto::types::{BodyStructure, MessageSection, SectionPath};
use mailparse::{MailHeaderMap, ParsedMail};
use serde_json::json;
use tauri::AppHandle;

use crate::attachments;
use crate::db::{self, attachments as db_attachments, folders, messages};
use crate::sync::connection;

type ImapSession = imap::Session<native_tls::TlsStream<std::net::TcpStream>>;

/// 与正文一致：整封取回的上限（只在拿不到 BODYSTRUCTURE、回退整封时生效）。
const MAX_RAW_BYTES: i64 = 30 * 1024 * 1024;
/// 单附件分段取回的上限：QQ 单附件最大 40 MB，留一点余量。
const MAX_PART_BYTES: i64 = 48 * 1024 * 1024;
/// 分段窗口 2 MB：公司网关按响应时长掐流，小窗口更稳，进度也更细。
const CHUNK_BYTES: usize = 2 * 1024 * 1024;
/// 断流重试时窗口最小缩到多少：再小就全是往返开销了。
const MIN_CHUNK_BYTES: usize = 256 * 1024;
/// 单个文件最多拆多少段（服务端若忽略 range，避免死循环）。
const MAX_CHUNKS: usize = 4096;
/// 同一次下载里断流续传的最大次数。
const MAX_SEGMENT_ATTEMPTS: usize = 4;

/// 取消下载的统一错误前缀：下载管理器据此把任务标成 canceled 而不是 error。
pub const CANCELED: &str = "canceled: 已取消下载";

/// 把单个附件下载到缓存目录（已缓存则直接返回路径），返回缓存文件的绝对路径。
pub fn download_to_cache(
    app: &AppHandle,
    message_id: &str,
    attachment_id: &str,
) -> Result<String, String> {
    download_to_cache_with(app, message_id, attachment_id, "manual", &|| false, &|_, _| {})
}

/// 同 `download_to_cache`；`is_canceled` 在每段取回前询问，
/// `on_progress(已取字节, 总字节)` 用来驱动界面进度。
///
/// 优先按 BODYSTRUCTURE 定位单个 part 分段取回（大附件不再受整封 30 MB 限制）；
/// 结构匹配不到时回退整封分段取回，再按文件名 / Content-ID 提取。
pub fn download_to_cache_with(
    app: &AppHandle,
    message_id: &str,
    attachment_id: &str,
    source: &str,
    is_canceled: &dyn Fn() -> bool,
    on_progress: &dyn Fn(i64, Option<i64>),
) -> Result<String, String> {
    if is_canceled() {
        return Err(CANCELED.to_string());
    }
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

    let folder = db::with_db(app, |conn| folders::get(conn, &folder_id))?
        .ok_or_else(|| "not-found: folder".to_string())?;
    let account_id = folder.account_id.clone();

    // 优先按 BODYSTRUCTURE 找到这个附件所在的 part。连接由下载池复用；
    // 结构查询失败时连接可能已错位，池子里会自动丢弃，随后回退整封。
    let plan = match crate::sync::download_session::with_session(app, &account_id, |session| {
        connection::select_folder(session, &folder.path)?;
        resolve_part(session, uid, &meta)
    }) {
        Ok(plan) => plan,
        Err(error) => {
            crate::log::warn(format!("[attach] BODYSTRUCTURE 读取失败，回退整封：{error}"));
            None
        }
    };

    let bytes = match plan {
        Some(plan) => {
            if plan.octets.unwrap_or(0) > MAX_PART_BYTES {
                return Err("unsupported: 附件超过 48MB，暂不下载".to_string());
            }
            download_part(app, &account_id, &folder.path, uid, &plan, is_canceled, on_progress)?
        }
        None => {
            if size.unwrap_or(0) > MAX_RAW_BYTES {
                return Err("unsupported: 这封邮件超过 30MB，暂不整封下载附件".to_string());
            }
            download_whole(
                app,
                &account_id,
                &folder.path,
                uid,
                size,
                &meta,
                is_canceled,
                on_progress,
            )?
        }
    };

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
            "source": source,
            "path": target.to_string_lossy()
        }),
    );
    Ok(target.to_string_lossy().to_string())
}

/// BODYSTRUCTURE 里定位到的一个附件分片。
struct PartPlan {
    /// IMAP 的 part 路径：`[2]` 对应 `BODY[2]`，`[1, 2]` 对应 `BODY[1.2]`
    path: Vec<u32>,
    label: String,
    /// 编码后的字节数（BODYSTRUCTURE octets），用作进度分母
    octets: Option<i64>,
}

struct NodeInfo {
    filename: Option<String>,
    content_id: Option<String>,
    octets: i64,
}

/// 取一次 BODYSTRUCTURE，按「库里记的 part → 文件名 → Content-ID → 唯一附件」匹配。
/// 匹配不到返回 None，由调用方回退整封（保证不会张冠李戴存错附件）。
fn resolve_part(
    session: &mut ImapSession,
    uid: i64,
    meta: &messages::Attachment,
) -> Result<Option<PartPlan>, String> {
    let fetches = session
        .uid_fetch(uid.to_string(), "BODYSTRUCTURE")
        .map_err(connection::map_imap_error)?;
    let Some(root) = fetches.iter().find_map(|fetch| fetch.bodystructure()) else {
        return Ok(None);
    };
    let mut nodes: Vec<(Vec<u32>, NodeInfo)> = Vec::new();
    collect_nodes(root, &[], &mut nodes);
    if nodes.is_empty() {
        return Ok(None);
    }

    let by_part = meta.part.as_deref().and_then(|want| {
        let want = want.trim();
        nodes
            .iter()
            .position(|(path, _)| label_of(path).eq_ignore_ascii_case(want))
    });
    let by_name = meta.filename.as_deref().and_then(|want| {
        nodes.iter().position(|(_, node)| {
            node.filename
                .as_deref()
                .map(|got| same_name(want, got))
                .unwrap_or(false)
        })
    });
    let by_cid = meta.content_id.as_deref().and_then(|want| {
        let want = want.trim_matches(|c| c == '<' || c == '>');
        nodes.iter().position(|(_, node)| {
            node.content_id
                .as_deref()
                .map(|got| got.trim_matches(|c| c == '<' || c == '>') == want)
                .unwrap_or(false)
        })
    });
    let index = by_part
        .or(by_name)
        .or(by_cid)
        .or_else(|| (nodes.len() == 1).then_some(0));
    let Some(index) = index else {
        return Ok(None);
    };
    let (path, node) = nodes.swap_remove(index);
    Ok(Some(PartPlan {
        label: label_of(&path),
        path,
        octets: (node.octets > 0).then_some(node.octets),
    }))
}

/// 按 IMAP 规则给 BODYSTRUCTURE 节点编号：multipart 的子节点从 1 递增，
/// 嵌套 multipart 继续拼成 `1.2`；非 multipart 的根节点就是 `1`。
fn collect_nodes(node: &BodyStructure, prefix: &[u32], out: &mut Vec<(Vec<u32>, NodeInfo)>) {
    let (common, other) = match node {
        BodyStructure::Multipart { bodies, .. } => {
            for (index, child) in bodies.iter().enumerate() {
                let mut path = prefix.to_vec();
                path.push(index as u32 + 1);
                collect_nodes(child, &path, out);
            }
            return;
        }
        BodyStructure::Basic { common, other, .. }
        | BodyStructure::Text { common, other, .. }
        | BodyStructure::Message { common, other, .. } => (common, other),
    };

    let disposition = common.disposition.as_ref();
    let filename = disposition
        .and_then(|item| param(item.params.as_deref(), "filename"))
        .or_else(|| param(common.ty.params.as_deref(), "name"));
    let is_attachment = disposition
        .map(|item| item.ty.eq_ignore_ascii_case("attachment"))
        .unwrap_or(false)
        || filename.is_some();
    if !is_attachment {
        return;
    }
    let path = if prefix.is_empty() {
        vec![1]
    } else {
        prefix.to_vec()
    };
    out.push((
        path,
        NodeInfo {
            filename,
            content_id: other.id.map(str::to_string),
            octets: other.octets as i64,
        },
    ));
}

fn param(params: Option<&[(&str, &str)]>, key: &str) -> Option<String> {
    params.and_then(|pairs| {
        pairs
            .iter()
            .find(|(name, _)| name.eq_ignore_ascii_case(key))
            .map(|(_, value)| (*value).to_string())
    })
}

fn label_of(path: &[u32]) -> String {
    path.iter()
        .map(u32::to_string)
        .collect::<Vec<_>>()
        .join(".")
}

/// BODYSTRUCTURE 里的文件名常带 RFC 2047 / 2231 编码：解一次再比较。
fn same_name(want: &str, got: &str) -> bool {
    let want = want.trim();
    let got = got.trim();
    if want.eq_ignore_ascii_case(got) {
        return true;
    }
    decode_filename(got).eq_ignore_ascii_case(want)
}

fn decode_filename(raw: &str) -> String {
    let header = format!(
        "Content-Disposition: attachment; filename=\"{}\"\r\n\r\n",
        raw.replace('"', "'")
    );
    if let Ok(mail) = mailparse::parse_mail(header.as_bytes()) {
        if let Some(name) = mail.get_content_disposition().params.get("filename") {
            return name.clone();
        }
    }
    raw.to_string()
}

/// 取附件所在 part 的 MIME 头（解码传输编码用）。
fn fetch_mime(session: &mut ImapSession, uid: i64, plan: &PartPlan) -> Result<Vec<u8>, String> {
    let query = format!("BODY.PEEK[{}.MIME]", plan.label);
    let fetches = session
        .uid_fetch(uid.to_string(), query)
        .map_err(connection::map_imap_error)?;
    Ok(fetches
        .iter()
        .find_map(|fetch| {
            fetch.section(&SectionPath::Part(
                plan.path.clone(),
                Some(MessageSection::Mime),
            ))
        })
        .map(|bytes| bytes.to_vec())
        .unwrap_or_default())
}

/// 分段下载单个 part：断流时保留已收字节，缩小窗口并在新连接上从断点续传。
fn download_part(
    app: &AppHandle,
    account_id: &str,
    folder_path: &str,
    uid: i64,
    plan: &PartPlan,
    is_canceled: &dyn Fn() -> bool,
    on_progress: &dyn Fn(i64, Option<i64>),
) -> Result<Vec<u8>, String> {
    let mut out: Vec<u8> = Vec::new();
    let mut chunk = CHUNK_BYTES;
    let mut attempt = 0;
    loop {
        let result = crate::sync::download_session::with_session(app, account_id, |session| {
            connection::select_folder(session, folder_path)?;
            let mime = fetch_mime(session, uid, plan)?;
            fetch_ranges(
                session,
                uid,
                Some(&plan.label),
                Some(&plan.path),
                plan.octets,
                chunk,
                is_canceled,
                on_progress,
                &mut out,
            )?;
            Ok(mime)
        });
        match result {
            Ok(mime) => {
                if mime.is_empty() {
                    return Err("unsupported: 服务器没有返回附件编码信息，请重试".to_string());
                }
                return decode_part(&mime, &out);
            }
            Err(error) => {
                if is_canceled() {
                    return Err(CANCELED.to_string());
                }
                if !error.starts_with("network:") || attempt >= MAX_SEGMENT_ATTEMPTS {
                    return Err(error);
                }
                attempt += 1;
                chunk = (chunk / 2).max(MIN_CHUNK_BYTES);
                crate::log::warn(format!(
                    "[attach] 分段中断，从 {} 字节续传（窗口 {} KB）：{error}",
                    out.len(),
                    chunk / 1024
                ));
                std::thread::sleep(std::time::Duration::from_millis(800 * attempt as u64));
            }
        }
    }
}

/// 整封回退路径：同样支持断点续传，取完再按文件名 / Content-ID 提取附件。
fn download_whole(
    app: &AppHandle,
    account_id: &str,
    folder_path: &str,
    uid: i64,
    total: Option<i64>,
    meta: &messages::Attachment,
    is_canceled: &dyn Fn() -> bool,
    on_progress: &dyn Fn(i64, Option<i64>),
) -> Result<Vec<u8>, String> {
    let mut out: Vec<u8> = Vec::new();
    let mut chunk = CHUNK_BYTES;
    let mut attempt = 0;
    loop {
        let result = crate::sync::download_session::with_session(app, account_id, |session| {
            connection::select_folder(session, folder_path)?;
            fetch_ranges(
                session,
                uid,
                None,
                None,
                total,
                chunk,
                is_canceled,
                on_progress,
                &mut out,
            )
        });
        match result {
            Ok(()) => {
                return extract_attachment(
                    &out,
                    meta.filename.as_deref(),
                    meta.content_id.as_deref(),
                )
            }
            Err(error) => {
                if is_canceled() {
                    return Err(CANCELED.to_string());
                }
                if !error.starts_with("network:") || attempt >= MAX_SEGMENT_ATTEMPTS {
                    return Err(error);
                }
                attempt += 1;
                chunk = (chunk / 2).max(MIN_CHUNK_BYTES);
                crate::log::warn(format!(
                    "[attach] 整封分段中断，从 {} 字节续传（窗口 {} KB）：{error}",
                    out.len(),
                    chunk / 1024
                ));
                std::thread::sleep(std::time::Duration::from_millis(800 * attempt as u64));
            }
        }
    }
}

/// 把 MIME 头 + 编码后的正文拼成单段邮件，交给 mailparse 解码传输编码。
fn decode_part(mime_headers: &[u8], encoded: &[u8]) -> Result<Vec<u8>, String> {
    // 去掉服务器附带的尾部空行，保证头和正文之间只有一组 CRLF
    let mut end = mime_headers.len();
    while end > 0 && matches!(mime_headers[end - 1], b'\r' | b'\n') {
        end -= 1;
    }
    let mut raw = Vec::with_capacity(end + encoded.len() + 4);
    raw.extend_from_slice(&mime_headers[..end]);
    raw.extend_from_slice(b"\r\n\r\n");
    raw.extend_from_slice(encoded);
    let mail = mailparse::parse_mail(&raw)
        .map_err(|error| format!("internal: 解析附件失败：{error}"))?;
    mail.get_body_raw()
        .map_err(|error| format!("internal: 解码附件失败：{error}"))
}

/// 用 `BODY.PEEK[...]<start.len>` 分段取回（整封或单个 part）。
/// `label = None` 表示整封；已收字节累积在 `out` 里，重连后从 `out.len()` 继续。
/// 每次取回后回调进度，取消在下一段前生效。
fn fetch_ranges(
    session: &mut ImapSession,
    uid: i64,
    label: Option<&str>,
    path: Option<&[u32]>,
    total: Option<i64>,
    chunk: usize,
    is_canceled: &dyn Fn() -> bool,
    on_progress: &dyn Fn(i64, Option<i64>),
    out: &mut Vec<u8>,
) -> Result<(), String> {
    for _ in 0..MAX_CHUNKS {
        if is_canceled() {
            return Err(CANCELED.to_string());
        }
        let start = out.len();
        let query = match label {
            Some(label) => format!("BODY.PEEK[{label}]<{start}.{chunk}>"),
            None => format!("BODY.PEEK[]<{start}.{chunk}>"),
        };
        let fetches = session
            .uid_fetch(uid.to_string(), &query)
            .map_err(connection::map_imap_error)?;
        let bytes = fetches
            .iter()
            .find_map(|fetch| match path {
                Some(path) => fetch.section(&SectionPath::Part(path.to_vec(), None)),
                None => fetch.body(),
            })
            .map(|bytes| bytes.to_vec())
            .unwrap_or_default();
        if bytes.is_empty() {
            break;
        }
        let received = bytes.len();
        out.extend_from_slice(&bytes);
        on_progress(out.len() as i64, total);
        // 不足一窗说明已经取到末尾；有总量时也以总量收口
        if received < chunk {
            break;
        }
        if let Some(total) = total {
            if out.len() as i64 >= total {
                break;
            }
        }
    }
    if out.is_empty() {
        return Err("network: 服务器没有返回这封邮件的内容".to_string());
    }
    Ok(())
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
