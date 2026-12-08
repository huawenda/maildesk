use std::net::{TcpStream, ToSocketAddrs};
use std::time::Duration;

use imap::Session;
use native_tls::{TlsConnector, TlsStream};

/// 连接参数：与 `src/main/sync/connection.ts` 的 `ImapTarget` 对齐。
pub struct Target {
    pub host: String,
    pub port: u16,
    pub security: String,
    pub username: String,
}

/// 从库里的账户行构造连接参数（M3 的文件夹扫描 / 收信会用）。
#[allow(dead_code)]
pub fn target_from(account: &crate::db::accounts::Account) -> Target {
    Target {
        host: account.imap_host.clone(),
        port: account.imap_port.clamp(1, 65535) as u16,
        security: account.security.clone(),
        username: account.username.clone(),
    }
}

/// tls-insecure / starttls-insecure 是显式选项：仍然加密，但跳过证书校验（公司自签名证书）。
fn build_connector(security: &str) -> Result<TlsConnector, String> {
    let verify = !matches!(security, "tls-insecure" | "starttls-insecure");
    let mut builder = TlsConnector::builder();
    if !verify {
        // 等价于 Node 的 rejectUnauthorized: false；链与主机名一起跳过
        builder.danger_accept_invalid_certs(true);
        builder.danger_accept_invalid_hostnames(true);
    }
    builder
        .build()
        .map_err(|error| format!("tls: 创建 TLS 连接器失败：{error}"))
}

fn tcp_connect(host: &str, port: u16) -> Result<TcpStream, String> {
    let timeout = Duration::from_secs(30);
    let addrs = (host, port)
        .to_socket_addrs()
        .map_err(|error| format!("network: 解析主机失败：{error}"))?;
    let mut last_error: Option<std::io::Error> = None;
    for addr in addrs {
        match TcpStream::connect_timeout(&addr, timeout) {
            Ok(stream) => {
                // 弱网 / 企业网关下读超时给 120s，与 Electron 侧 socketTimeout 一致
                let _ = stream.set_read_timeout(Some(Duration::from_secs(120)));
                let _ = stream.set_write_timeout(Some(Duration::from_secs(120)));
                return Ok(stream);
            }
            Err(error) => last_error = Some(error),
        }
    }
    Err(format!(
        "network: 无法连接 {}:{}（{}）",
        host,
        port,
        last_error
            .map(|error| error.to_string())
            .unwrap_or_else(|| "没有可用地址".to_string())
    ))
}

/// 建立已登录会话。starttls 必须真正升级成功，失败不退回明文。
pub fn open(target: &Target, password: &str) -> Result<Session<TlsStream<TcpStream>>, String> {
    let connector = build_connector(&target.security)?;
    let tcp = tcp_connect(&target.host, target.port)?;

    let session = match target.security.as_str() {
        "tls" | "tls-insecure" => {
            let stream = connector
                .connect(&target.host, tcp)
                .map_err(|error| format!("tls: TLS 握手失败：{error}"))?;
            let mut client = imap::Client::new(stream);
            client.read_greeting().map_err(map_imap_error)?;
            client
                .login(&target.username, password)
                .map_err(|(error, _)| map_imap_error(error))?
        }
        "starttls" | "starttls-insecure" => {
            let mut client = imap::Client::new(tcp);
            client.read_greeting().map_err(map_imap_error)?;
            let client = client
                .secure(&target.host, &connector)
                .map_err(map_imap_error)?;
            client
                .login(&target.username, password)
                .map_err(|(error, _)| map_imap_error(error))?
        }
        "none" => return Err("unsupported: 暂不支持不加密的 IMAP 连接".to_string()),
        other => return Err(format!("bad-request: 未知的安全类型 {other}")),
    };

    Ok(session)
}

/// QQ 的 LIST 名与实际命令里用的名字不一致（`Sent Messages` → `Sent`、`Deleted Messages` → `Trash`）。
/// SELECT / COPY 都按这个候选表逐个尝试，其余邮箱第一个就能命中。
pub fn candidates(path: &str) -> Vec<String> {
    let mut names = vec![path.to_string()];
    if let Some(stripped) = path.strip_suffix(" Messages") {
        names.push(stripped.to_string());
    }
    if path == "Deleted Messages" {
        names.push("Trash".to_string());
        names.push("Deleted Items".to_string());
    }
    names
}

/// 选文件夹，失败时按别名重试。
pub fn select_folder(
    session: &mut Session<TlsStream<TcpStream>>,
    path: &str,
) -> Result<imap::types::Mailbox, String> {
    let mut last_error = None;
    for candidate in candidates(path) {
        match session.select(crate::sync::mailbox::literal(&candidate)) {
            Ok(mailbox) => return Ok(mailbox),
            Err(error) => last_error = Some(error),
        }
    }
    Err(map_imap_error(
        last_error.expect("至少尝试过一个候选名"),
    ))
}

/// 把 imap 库的错误翻成前端认识的 `"<code>: <说明>"`，措辞与 `net/probe.ts` 对齐。
pub fn map_imap_error(error: imap::Error) -> String {
    let text = error.to_string();
    let lower = text.to_lowercase();
    if lower.contains("authentication") || lower.contains("login failed") || lower.contains("invalid credentials") {
        format!("auth: 认证失败：账号或密码不对（QQ/163 这类要用授权码，不是网页登录密码）。原始错误：{text}")
    } else if lower.contains("certificate") || lower.contains("verify") || lower.contains("handshake") {
        format!("tls: 服务器证书校验失败，可改用「跳过证书校验」再试。原始错误：{text}")
    } else if lower.contains("starttls") {
        format!("unsupported: 服务器没有提供 STARTTLS。先确认端口（STARTTLS 常用 143）。原始错误：{text}")
    } else if lower.contains("resolve") || lower.contains("connection refused") {
        format!("network: 网络不可达或端口拒绝连接。原始错误：{text}")
    } else {
        format!("network: 连接失败：{text}")
    }
}

/// 把 `"code: 说明"` 拆成 (code, message)，给 TestResult 用。
pub fn split_error(error: String) -> (String, String) {
    match error.split_once(':') {
        Some((code, rest))
            if matches!(
                code,
                "bad-request" | "network" | "tls" | "auth" | "unsupported" | "not-found" | "db" | "internal"
            ) =>
        {
            (code.to_string(), rest.trim().to_string())
        }
        _ => ("network".to_string(), error),
    }
}
