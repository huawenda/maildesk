use base64::Engine as _;

/// IMAP 邮箱名是 modified UTF-7（`&UXZO1mWHTvZZOQ-`）。库里的 `path` 与前端显示统一用
/// UTF-8（与 Electron 版 imapflow 存的格式一致），只在发命令时编码回 UTF-7。
pub fn decode(raw: &str) -> String {
    let mut out = String::new();
    let mut rest = raw;
    while let Some(start) = rest.find('&') {
        out.push_str(&rest[..start]);
        let tail = &rest[start + 1..];
        let Some(end) = tail.find('-') else {
            out.push('&');
            out.push_str(tail);
            return out;
        };
        let encoded = &tail[..end];
        if encoded.is_empty() {
            out.push('&');
        } else {
            let b64 = encoded.replace(',', "/");
            if let Ok(bytes) = base64::engine::general_purpose::STANDARD_NO_PAD.decode(&b64) {
                let units: Vec<u16> = bytes
                    .chunks(2)
                    .filter_map(|pair| {
                        (pair.len() == 2).then(|| u16::from_be_bytes([pair[0], pair[1]]))
                    })
                    .collect();
                out.push_str(&String::from_utf16_lossy(&units));
            }
        }
        rest = &tail[end + 1..];
    }
    out.push_str(rest);
    out
}

pub fn encode(path: &str) -> String {
    let mut out = String::new();
    let mut pending: Vec<u16> = Vec::new();
    for ch in path.chars() {
        if ch == '&' {
            flush(&mut out, &mut pending);
            out.push_str("&-");
        } else if ch.is_ascii() {
            flush(&mut out, &mut pending);
            out.push(ch);
        } else {
            let mut buffer = [0u16; 2];
            pending.extend_from_slice(ch.encode_utf16(&mut buffer));
        }
    }
    flush(&mut out, &mut pending);
    out
}

fn flush(out: &mut String, pending: &mut Vec<u16>) {
    if pending.is_empty() {
        return;
    }
    let mut bytes = Vec::with_capacity(pending.len() * 2);
    for unit in pending.iter() {
        bytes.extend_from_slice(&unit.to_be_bytes());
    }
    let encoded = base64::engine::general_purpose::STANDARD_NO_PAD
        .encode(&bytes)
        .replace('/', ",");
    out.push('&');
    out.push_str(&encoded);
    out.push('-');
    pending.clear();
}

/// 发 SELECT / STATUS 用：先编码回 UTF-7；含空格、引号、反斜杠才加引号。
/// 无条件加引号在 QQ 上会被当成另一个名字（`SELECT "INBOX"` → NONEXISTENT）。
pub fn literal(path: &str) -> String {
    let encoded = encode(path);
    if encoded
        .chars()
        .any(|c| c.is_whitespace() || c == '"' || c == '\\')
    {
        format!("\"{}\"", encoded.replace('\\', "\\\\").replace('"', "\\\""))
    } else {
        encoded
    }
}
