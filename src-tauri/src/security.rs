use windows::Win32::Foundation::{LocalFree, HLOCAL};
use windows::Win32::Security::Cryptography::{
    CryptProtectData, CryptUnprotectData, CRYPT_INTEGER_BLOB,
};

/// 与 `src/main/security/credentials.ts` 的 scheme 取值保持一致。
///
/// 实测（Electron 45.4.1 / Chrome 156）：`safeStorage` 在 Windows 上已改为
/// **App-Bound Encryption**，密文是 `v10` + 约 44 字节的短包，不是 DPAPI blob，
/// 且与写入时的可执行文件绑定——Electron 自己换一个 exe 都解不开，Tauri 更不可能。
/// 因此老库里的 `scheme = dpapi` 密文只能尽量尝试 `CryptUnprotectData`：
/// 老版本（真 DPAPI）能解开；App-Bound 密文会失败，由上层提示用户重新输入一次密码。
/// 本模块写回时仍用 `v10` + DPAPI，保证 Tauri 自身往返一致；回滚到 Electron 需要重登。
pub struct Sealed {
    pub scheme: &'static str,
    pub secret: Vec<u8>,
}

/// Electron（Chromium OSCrypt）在 Windows 上给 DPAPI 密文加了 `v10` 前缀，
/// 写回库时也必须带上，否则回滚到 Electron 后 `safeStorage.decryptString` 会拒绝。
const V10: &[u8] = b"v10";

pub fn seal(password: &str) -> Sealed {
    match protect(password.as_bytes()) {
        Some(bytes) => {
            let mut secret = Vec::with_capacity(V10.len() + bytes.len());
            secret.extend_from_slice(V10);
            secret.extend_from_slice(&bytes);
            Sealed {
                scheme: "dpapi",
                secret,
            }
        }
        // 极少数无凭据环境下 DPAPI 不可用：与旧实现一样降级为明文并标记 scheme
        None => Sealed {
            scheme: "plain",
            secret: password.as_bytes().to_vec(),
        },
    }
}

pub fn open(scheme: &str, secret: &[u8]) -> Option<String> {
    match scheme {
        "plain" => String::from_utf8(secret.to_vec()).ok(),
        "dpapi" => {
            // 兼容：老库里必然带 v10；这里也接受不带前缀的裸 DPAPI 密文
            let data = secret.strip_prefix(V10).unwrap_or(secret);
            unprotect(data).and_then(|bytes| String::from_utf8(bytes).ok())
        }
        _ => None,
    }
}

fn blob(data: &[u8]) -> CRYPT_INTEGER_BLOB {
    CRYPT_INTEGER_BLOB {
        cbData: data.len() as u32,
        pbData: data.as_ptr() as *mut u8,
    }
}

fn protect(data: &[u8]) -> Option<Vec<u8>> {
    unsafe {
        let input = blob(data);
        let mut output = CRYPT_INTEGER_BLOB::default();
        CryptProtectData(&input, None, None, None, None, 0, &mut output).ok()?;
        Some(take_output(output))
    }
}

fn unprotect(data: &[u8]) -> Option<Vec<u8>> {
    unsafe {
        let input = blob(data);
        // 先按当前用户解；失败再试 LocalMachine（旧环境可能用机器 scope 加密）
        for flags in [
            0u32,
            windows::Win32::Security::Cryptography::CRYPTPROTECT_LOCAL_MACHINE,
        ] {
            let mut output = CRYPT_INTEGER_BLOB::default();
            if CryptUnprotectData(&input, None, None, None, None, flags, &mut output).is_ok() {
                return Some(take_output(output));
            }
        }
        None
    }
}

unsafe fn take_output(output: CRYPT_INTEGER_BLOB) -> Vec<u8> {
    if output.pbData.is_null() || output.cbData == 0 {
        return Vec::new();
    }
    let bytes = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
    let _ = LocalFree(Some(HLOCAL(output.pbData as *mut core::ffi::c_void)));
    bytes
}

#[cfg(test)]
mod tests {
    use super::{open, seal};

    /// 验证 Rust 侧的 `v10` + DPAPI 加解密自洽（Tauri 自己写入、自己读取）。
    #[test]
    fn dpapi_roundtrip() {
        let password = "授权码-with-ascii-123";
        let sealed = seal(password);
        assert_eq!(sealed.scheme, "dpapi");
        assert!(sealed.secret.starts_with(b"v10"));
        assert!(sealed.secret.len() > 3);
        assert_eq!(open(sealed.scheme, &sealed.secret).as_deref(), Some(password));
    }

    #[test]
    fn plain_scheme_still_reads() {
        assert_eq!(open("plain", b"hello"), Some("hello".to_string()));
        assert_eq!(open("unknown", b"hello"), None);
    }

    /// 诊断用：打印本机真实 `%APPDATA%\maildesk\maildesk.db` 里每条凭据能否解密。
    /// Electron 45 的 App-Bound 密文会显示 FAIL——这是预期，不是 bug。
    /// 默认 ignore，只在实机迁移/排查时手动跑。
    #[test]
    #[ignore = "读取本机真实库，仅手动诊断"]
    fn inspect_real_database_credentials() {
        let conn = rusqlite::Connection::open(crate::env::db_path()).expect("打开真实库");
        let mut stmt = conn
            .prepare("SELECT account_id, scheme, secret FROM credential")
            .expect("读取 credential");
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Vec<u8>>(2)?,
                ))
            })
            .expect("查询 credential");
        for row in rows {
            let (account_id, scheme, secret) = row.expect("凭据行");
            let head = String::from_utf8_lossy(&secret[..secret.len().min(3)]).to_string();
            let ok = open(&scheme, &secret).is_some();
            println!(
                "{account_id} scheme={scheme} len={} head={head:?} decrypt={}",
                secret.len(),
                if ok { "OK" } else { "FAIL" }
            );
        }
    }
}
