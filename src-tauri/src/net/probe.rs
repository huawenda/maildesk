use serde_json::{json, Value};

use crate::db::accounts::AccountInput;
use crate::sync::connection::{self, Target};

/// 「测试连接」走一次真实 IMAP 登录（认证成功即断开，不选邮箱、不拉邮件）。
/// 参数必须与真实同步完全一致（`sync::connection::open`），否则会出现
/// 「测试报错、保存后却能收信」的误导（用户实测过）。
pub fn probe(input: &AccountInput) -> Value {
    let target = Target {
        host: input.imap_host.trim().to_string(),
        port: input.imap_port.clamp(1, 65535) as u16,
        security: input.security.clone(),
        username: if input.username.trim().is_empty() {
            input.email.clone()
        } else {
            input.username.trim().to_string()
        },
    };

    match connection::open(&target, &input.password) {
        Ok(mut session) => {
            let folders = session.list(None, None).map(|list| list.len()).unwrap_or(0);
            let _ = session.logout();
            let suffix = if matches!(target.security.as_str(), "tls-insecure" | "starttls-insecure") {
                "（连接已加密，但未校验证书）"
            } else {
                ""
            };
            let message = if folders > 0 {
                format!("登录成功，可见 {folders} 个文件夹{suffix}")
            } else {
                format!("登录成功{suffix}")
            };
            json!({ "ok": true, "folders": folders, "message": message })
        }
        Err(error) => {
            let (code, message) = connection::split_error(error);
            json!({ "ok": false, "code": code, "message": message })
        }
    }
}
