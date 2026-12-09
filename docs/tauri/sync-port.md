# 同步链路移植规格

> 目标：把 `src/main/sync/**` 的行为**逐条**搬到 Rust，而不是「重写一个新同步器」。
> 行为口径的正式描述仍是 [docs/sync.md](../sync.md)；本文只记「怎么对应」和「哪些常量/策略不能丢」。

## 1. 模块映射

| TS（现状） | Rust（目标） | 职责 |
| --- | --- | --- |
| `sync/connection.ts` | `sync/connection.rs` | 连接参数构造，测试连接与真实同步共用 |
| `sync/manager.ts` | `sync/mod.rs` | 引擎注册表、事件广播、附件下载管理、状态聚合 |
| `sync/engine.ts` | `sync/engine.rs` | 生命周期、队列、定时器、对账/回溯调度 |
| `sync/folder-refresh.ts` | `sync/folders.rs` | 文件夹清单与 STATUS 刷新 |
| `sync/reconcile.ts` | `sync/reconcile.rs` | 双向对账（UID/FLAGS/Message-ID 认领） |
| `sync/bodies.ts` | `sync/bodies.rs` | 正文补齐链与进度 |
| `sync/body-chunks.ts` | `sync/body_chunks.rs` | 正文按块取回（多封合并成 BODY[part] 批量） |
| `sync/attachment-download.ts` | `sync/attachment.rs` | 附件分段下载、重试、取消 |
| `sync/attachment-tail.ts` | `sync/attachment_tail.rs` | 「数据已全但流未结束」判定与收尾 |
| `sync/parse.ts` | `sync/parse.rs` | BODYSTRUCTURE/part、MIME 解码、摘要 |
| `sync/archive.ts` | `sync/archive.rs` | 自动归档（先缓存再删服务器副本） |
| `sync/maintenance.ts` | `sync/maintenance.rs` | 一次性历史修补（附件标记、收件人姓名） |
| `sync/eml.ts` | `sync/eml.rs` | 导出 `.eml` |

## 2. 连接参数必须一一对应

来源：[connection.ts](../../src/main/sync/connection.ts)。

| 参数 | 现值 | Rust 侧要求 |
| --- | --- | --- |
| 隐式 TLS | `security = "tls"` → 直连 993 | `connect_tls` |
| STARTTLS | `starttls` / `starttls-insecure` → **强制升级** | 必须先发 `STARTTLS` 再握手；不允许机会式降级 |
| 证书校验 | 仅 `tls` / `starttls` 校验；`*-insecure` 关闭 | `danger_accept_invalid_certs(true)`（native-tls） |
| 连接超时 | 30 s | 同名参数 |
| 问候超时 | 30 s | 同名参数 |
| socket 超时 | 120 s | 同名参数 |
| clientInfo | `MailDesk <version>` | 保持可识别 |

注意：QQ 账户走「993 + 校验证书 + 授权码」；公司账户走「143 + STARTTLS + 忽略证书」。
两者必须共用**同一个**连接参数构造函数，禁止测试连接与真实同步各写一套（历史上出过
「测试报错、保存后能收」的误导）。

## 3. 行为对齐清单（丢一条就会退化成「能连上但不对」）

| 机制 | 现值 | 来源 |
| --- | --- | --- |
| 收件箱轮询 | **60 s**（QQ 的 IDLE 不主动推，必须靠轮询兜底） | `engine.ts` `POLL_INTERVAL` |
| 对账间隔 | **3 min**，每 5 轮做一次深扫 | `engine.ts` `RECONCILE_INTERVAL` / `DEEP_RECONCILE_EVERY` |
| 文件夹树刷新 | **15 min**（或手动同步 / 进程首轮） | `engine.ts` `FOLDER_REFRESH_INTERVAL` |
| 进入 IDLE 的延迟 | **5 s**（库默认 15 s，已调短） | `engine.ts` `autoIdleDelay` |
| 正文连接保活 | **60 s NOOP**；正文连接不参与 IDLE（网关 2–3 分钟回收会话） | `engine.ts` `BODY_KEEPALIVE_MS` |
| 正文批次 | 每批 500 封，最多 3 轮换连接 | `bodies.ts` `BODY_BATCH` / `BODY_PASSES` |
| 内联取正文阈值 | 单文件夹 ≤ 150 封时同步内联取，超过交给后台链 | `docs/sync.md` 正文与内联取信一节 |
| 摘要修复批量 | **50 封/批，最多 200 轮**（避免老数据首启把 500 封 HTML 同时读入内存） | `engine.ts` `repairSnippets()` |
| 附件分段窗口 | 默认 **2 MB**，最小 256 KB，环境变量可覆盖 | `attachment-download.ts` `ATTACHMENT_CHUNK` |
| 附件失败重试 | 最多 **5 次**，窗口对半缩小；仅瞬时错误重试 | 同上 `ATTACHMENT_RETRIES` / `ATTACHMENT_TRANSIENT` |
| 附件判停滞 | 60 s 无新字节判定 stalled | 同上 `ATTACHMENT_STALL_MS` |
| 流末尾收尾 | 已收字节与 `total` 相差 ≤ 4 字节、且安静超过 5 s → 主动结束，不整段重下（4 字节是 BODYSTRUCTURE 估算误差的容差） | `sync/attachment-tail.ts` |
| 落盘方式 | 写 `.part` 再 rename；中断不留半截缓存 | `attachments.ts` `streamToFile()` |
| 附件缓存上限 | 1 GB，按 mtime LRU；归档邮件的附件不参与淘汰 | `attachments.ts` `CACHE_LIMIT` |
| 下载取消语义 | 取消标记是**每次尝试的局部标志**；取消同时把 job 从任务表摘掉 | `attachment-download.ts`（2026-12-08 修复） |

## 4. 收信主流程（按现有顺序）

1. `refreshFolders()`：LIST + STATUS，写回 `uid_next` / 封数 / 未读；
2. `syncFolder()`：SELECT → 从 `last_synced_uid + 1` 增量拉（`UID FETCH` 头部 + `BODYSTRUCTURE`）；
3. 先落库头部并发 `messages { added }`，让列表立刻可见；
4. 正文：≤ 150 封则同锁内取完，否则交给后台正文链；
5. 内联取完补发 `messages { added: 0, bodiesDone: true }`，触发摘要/附件标记刷新；
6. 断流重试包在单文件夹同步外层；重连后从游标继续。

要求：顺序与事件时机保持一致，前端对 `added > 0` / `bodiesDone` 的刷新语义有依赖。

## 5. 附件分段下载（最容易踩坑的一段）

```rust
// 语义要点，不是最终实现
loop attempt in 0..5 {
    if canceled { return None }                       // 局部标志，不是全局 set
    match fetch_part_ranged(uid, part, offset, chunk) {
        Ok(bytes) if complete  => finalize_and_rename(),
        Ok(_) if stalled_60s   => shrink_chunk(),
        Err(e) if transient    => shrink_chunk(),
        Err(e)                 => emit_error(); return Err(e),
    }
}
```

- 每块用 `UID FETCH BODY.PEEK[part]<offset.length>`，按 literal **边收边写**，不要整块入内存；
- 只看 `RFC822.SIZE` 与实际字节判断是否收完；
- 取消后 `pending` 状态归零，重试必须能立刻重新开始（不允许复用已返回 null 的旧任务）。

## 6. 对账 / 回溯 / 归档 / 本地账户

| 能力 | 移植要点 |
| --- | --- |
| 双向对账 | 枚举 UID+FLAGS → 补拉缺失、删本地多余、回读已读；Message-ID 认领「服务器侧移动」 |
| 历史回溯 | `backfill_uid` 游标向前翻，`< 1` 表示到底；每批结束后推进并落库 |
| 自动归档 | 先缓存正文与附件，再删服务器副本；附件 LRU 保护归档行 |
| 本地账户 | `folder.local = 1` 永不参与网络；本地移动/删除、合成负 UID |
| 待推送已读 | `(folderId, uid) → bool` 队列，对账时批量 `UID STORE` |

## 7. 数据层

- 单写者：所有写操作经一个 `DbActor`（`mpsc`）串行，避免多连接写冲突；读可用连接池；
- `journal_mode=WAL`、`synchronous=NORMAL`（弱 VDI 机器上磁盘延迟高，收益明显）；
- 迁移 v1–v17 的 SQL 直接沿用，迁移记录同步到 `docs/data-model.md`（切换时合并）；
- FTS5 `unicode61` 与 `bm25` 排序保持不变；
- **凭据（M1 已实测，原假设不成立）**：老库里可能残留 Electron `safeStorage` 的 `v10` 密文，
  也可能是**裸 DPAPI blob**（实测 246 字节、无 `v10`）。后者若来自另一台机器 / 另一个环境，
  本机拿不到对应 DPAPI 主密钥，`CryptUnprotectData` 在用户与机器 scope 下都会失败；
  Rust 侧 `open()` 先剥离 `v10` 再解，失败回退 `CRYPTPROTECT_LOCAL_MACHINE`，仍失败即视为「需要重填」；
  `plain` 按 UTF-8 读。重填并保存后由 Tauri 写回 `v10` + DPAPI，实测可解、重启后仍可用。
  Tauri 自己的写入用 `v10` + DPAPI（`security.rs`），保证自身往返一致；回滚到 Electron 同样需要重登。
  **不要换 keyring**，也不要在启动时因为解不开就清空 credential。

## 8. 测试策略

| 对象 | 方式 |
| --- | --- |
| `parse.ts` 全量逻辑 | 逐函数移植，`#[test]` 对齐现有 [parse.test.ts](../../src/main/sync/parse.test.ts) 的用例 |
| 迁移与事务 | rusqlite 内存库，复用现有 SQL 与断言 |
| 分组/格式化 | 仍在前端 TS，`vitest` 不动 |
| 同步行为 | 公司网络 + QQ 双账户冒烟（见 `validation.md`），不做网络单测 |

## 9. 移植顺序建议

`parse.rs`（纯逻辑、有测试）→ `db`（迁移 + 查询）→ `attachments`（流式落盘 + LRU）→
`connection`（两种安全形态）→ `bodies` → `engine`（定时器/队列）→ `reconcile`/`archive` →
`manager`（事件与下载管理）。

## 10. 未决问题

1. Rust IMAP 库对 STARTTLS 的原生支持程度（可能需要手写 `STARTTLS` 命令后升级连接）；
2. literal 流式读取的 API 形态（决定 watchdog 与「末尾收尾」怎么实现）；
3. 服务端会话并发上限（正文 worker 数量在 QQ 与公司网关上的实际可用值）；
4. IDLE 被网关静默断开后的行为差异，是否需要在 Rust 侧重置 60 s 轮询的相位。

## 11. 变更记录

| 日期 | 变更 |
| --- | --- |
| 2026-12-08 | 初版：模块映射、连接参数对齐、行为对齐清单（14 项）、分段下载语义、测试策略与未决问题 |
| 2026-12-08 | 复审：补收尾条件容差（≤4 字节 / `total` 未知不收尾）、凭据沿用 DPAPI 与 `plain` 兜底、修正笔误 |
| 2026-12-08 | 三轮审：模块映射补 `body-chunks` / `attachment-tail`；行为清单补「文件夹树 15 min 刷新」 |
| 2026-12-08 | M1 实测修正凭据结论：Electron 45 的 `safeStorage` 已是 App-Bound Encryption（非 DPAPI、绑定 exe），Tauri 无法复用老凭据，升级需重登一次；Rust 保留 `v10` + DPAPI 用于自身写入 |
| 2026-12-08 | M3 连接层落地：`sync/connection.rs` 用 `imap` crate 2.4.1 + native-tls 实现隐式 TLS / 强制 STARTTLS（失败不退回明文）与忽略证书；`net/probe.rs` 复用同一连接函数；`sync/scan.rs` 完成 LIST + STATUS 写库（保留用户 enabled 选择、清理服务器已删文件夹）。QQ 993 实测可完成握手并返回 `auth`（错误密码） |
| 2026-12-08 | M3 收信落地：`sync/fetch.rs` 按文件夹 SELECT + `UID FETCH (UID FLAGS INTERNALDATE ENVELOPE RFC822.SIZE)` 写库并推进游标，UIDVALIDITY 变化走整箱重拉（保留归档行）；`messages::save_incoming` 事务内 upsert。实测 QQ 一次拉回 282 封。坑：LIST 必须 `""` + `*`；SELECT 裸名不要加引号 |
| 2026-12-08 | M3 正文与状态：`sync/body.rs` 在本地无正文时 `SELECT` 后 `UID FETCH BODY.PEEK[]`，mailparse 拆 plain/html/附件元数据；`set_parsed_body` 事务写库。`sync:status` 改为 managed state（disconnected/connecting/error/idle + lastSyncAt），同步前后推 `sync:event` 的 state 事件。正文整封上限 30MB，超过暂不拉 |
| 2026-12-08 | 稳定性与 QQ 兼容：`ipc_request` 改 async，避免同步期间阻塞主线程；扫描去掉逐个 STATUS；SELECT 失败时按别名重试（QQ 的 `Sent Messages` 实际是 `Sent`，`Deleted Messages` 是 `Trash`/`Deleted Items`）。imapflow 不做这层映射，原项目两个箱子一直是空的 |
| 2026-12-08 | 附件下载落地：`sync/attachment.rs` 整封取回后用 mailparse 按文件名 / Content-ID 提取附件，`.part` 落盘后改名并回写 `cached_at`；`attachments:download` 接通，打开 / 预览 / 保存 / 批量保存未缓存时先补下载。M3 后续再把整封取回换成按 BODYSTRUCTURE 分段（大附件与 30MB 上限） |
| 2026-12-08 | 收件箱轮询：`sync/watcher.rs` 每 60 秒同步一次收件箱（`only_inbox`），启动 5 秒后先跑一轮；与手动同步互斥（connecting/syncing 跳过）。IDLE 与 3 分钟对账仍未实现，行为清单里「QQ 不主动推」的兜底先用轮询覆盖 |
| 2026-12-08 | 对账落地：每 3 轮轮询对收件箱执行一次 UID+FLAGS 全量比对，删除服务器已不存在的行（含附件缓存）、对齐服务器侧已读/星标；归档行跳过。本地已读尚未上行 STORE，对账只做正向对齐，避免把用户刚点开的邮件改回未读 |
| 2026-12-08 | 上行推送落地：`messages:set-read` / `set-flagged` 本地写完后调 `sync/store.rs`，按文件夹分组 `UID STORE ±FLAGS.SILENT (\\Seen / \\Flagged)`；本地文件夹与归档行跳过，失败静默（下一轮对账兜底）。对账仍保持正向对齐，未改回双向覆盖 |
| 2026-12-08 | 删除落地：`sync/mutate.rs` 按文件夹分组，默认 `UID COPY` 到 trash（候选名逐个尝试）+ `STORE +FLAGS.SILENT (\\Deleted)`，`permanent` 时额外 `UID EXPUNGE`；本地行与附件缓存同步删除（附件走外键级联）。不主动 EXPUNGE 非永久删除，避免清掉用户此前标记的邮件。移动 / 复制仍待做 |
| 2026-12-08 | 移动 / 复制落地：同账户 `UID COPY`（目标名按 `connection::candidates` 逐个尝试），移动额外 `\Deleted` + `UID EXPUNGE` 并删本地行与缓存；同文件夹的移动直接算成功。返回值按 TS 契约分开：`messages:move → {moved, failed}`、`messages:copy → {copied, failed}`（此前 copy 误复用 `moved`，界面会显示「已复制 undefined 封」）。实测 QQ：COPY 本身即时生效（同一会话 SELECT 立刻可见、`APPEND` 也通），但**新连接可能延迟看到副本**，所以目标文件夹的补同步放到后台线程重试（12 × 2.5s），不阻塞命令返回 |
| 2026-12-08 | 补同步收敛：`refresh_folder_until` 整轮只登录一次、按 2.5 s 间隔重试（12 轮），失败才重连——原实现每轮新建会话，最坏 30 s 内登录 12 次，容易被 QQ 限流并连累正常收信。另修「UIDVALIDITY 变化且本轮 fetch 为空」时 `max_uid` 沿用旧游标的问题：新箱 UID 从 1 起会永远从旧值 + 1 拉，整箱同步不到 |
| 2026-12-08 | 归档执行落地：`sync/archive.rs` 按规则挑候选（已读、未星标、超月数、未归档），正文与附件先落本地，确认齐全后才 `STORE \Deleted` + `UID EXPUNGE` 删服务器副本，随后写 `archived_at` 并搬进本地收件箱（`messages::archive_into_local_folder`，合成负数 UID）；服务端已不存在视为成功。`archive:run` 接通，`watcher` 每 6 小时检查一次自动归档（规则关闭 / 距上次不足 1 小时跳过），结果回写 `lastRunAt` / `lastResult` |
| 2026-12-08 | 文件夹批量操作接通：`folders:mark-read` 服务端一次 `STORE 1:* +FLAGS \Seen` + 本地一次 SQL；`folders:trash-all` 复用 `move_or_copy`（本地文件夹走纯 SQL 负 UID 搬移）；`folders:empty` 服务端 `STORE 1:* \Deleted` + `EXPUNGE`，换新连接复查 `EXISTS` 归零后才清本地并推进游标。坑：QQ 在批量 `UID EXPUNGE` 后会补发延迟的完成响应，紧接着 `LOGOUT` 会读到上一次的 tag 触发 imap crate 断言，所以 expunge 之后一律不再发命令、直接丢弃连接 |
| 2026-12-08 | 账户凭据：全量同步（轮询 / 同步全部）遇到读不到密码的账户改为跳过并继续，只有手动同步单个账户才返回 `auth:`；避免一个跨环境解不开的旧 DPAPI blob 每分钟把整轮收件箱轮询打成失败 |
| 2026-12-09 | 同步状态细化：每个文件夹同步时依次推 `selecting`（带文件夹）/ `fetching`（带文件夹）/ 有新增时的 `messages`；侧栏与标题栏的同步组件显示「正在打开 收件箱」「正在下载邮件…（Ns）」。**不预估进度分母**——QQ 的 UID 有空洞，`UIDNEXT` 不等于「最大 UID + 1」，按区间长度算出来的总量会让每个箱子都显示 0 / 1（已回退）；新增数量由 `messages` 事件展示。手动同步日志新增 `[sync] <文件夹> 新增 N 封（服务端 M 封）` |
| 2026-12-09 | 同步加固第二轮：⑧ 对账覆盖范围扩展——每 3 分钟只对收件箱，每 15 分钟对全部启用文件夹（服务器侧删除、已读/星标对齐），UID 查询改用有界范围 `1:{highest}`；⑨ 失败的文件夹整轮结束后用新连接各重试一次（QQ 解析失败多为瞬时）；⑩ 连接池建立连接写日志 `[session] … 建立新连接`，便于排查登录频率 |
| 2026-12-09 | 同步加固（多轮）：① 会话锁中毒不再永久打死同步（取回内部值）；② 单个文件夹失败立即丢弃连接、换新连接继续剩余箱子，不再整轮失败；③ 补缺改用有界范围 `1:{highest}`——QQ 对 `1:*` 的 `(UID)` 查询偶发无法解析，是「测试1 永远同步不过来」的根因；④ 正文合并 FETCH（8 封/命令）；⑤ 正文链空闲轮询 60s→20s；⑥ 每 15 分钟全文件夹增量刷新；⑦ 轮询与 IDLE 去重（45 秒内同步过就跳过）。实测四个「服务端多、本地少」的箱子一次手动同步全部补齐（diff 为空），正文删除后 20 秒内自动补回 |
| 2026-12-09 | 同步提速：新增 `sync/session.rs` 连接池——每个账户一条常驻连接，轮询 / 正文 / 回溯 / 对账 / 星标推送共用，不再每个动作 `LOGIN` 一次（QQ 登录频率敏感，这也是之前正文链被限流的根因）；出错自动丢连接、下次重连。另加「本地缺行修复」：文件夹同步后若服务端封数多于本地，拉一次 UID 列表、只补缺的 UID（解决历史上永久删除导致游标越过旧邮件、服务端多本地少却永远不同步的问题）。IDLE 触发同步加 60 秒冷却，避免 QQ 频繁 EXISTS 造成十几秒一轮的连接风暴 |
| 2026-12-09 | 正文链批量修正：原实现逐封新建 IMAP 连接，QQ 连续十几次登录后开始限流，正文进度卡在「0 / N」不动（面板缺正文 197 封不降的根因）。改为 `body::fetch_bodies` 按文件夹分组、**同一会话**一次取一批（16 封）；实测每批 16/16 成功、约 3 s 一批，196 封约 1 分钟补齐 |
| 2026-12-09 | 附件下载管理器落地：新增 `sync/download.rs` 维护会话内任务表；`attachments:download` 改后台线程并立即返回，状态 `downloading → done/error/canceled` 推 `attachments:downloads` 全量快照与 `attachments:state`，`attachments:progress` 开始 0、完成按 `BODYSTRUCTURE` 大小；`download_to_cache_with` 增加取消钩子，整封取回后写盘前检查标记；`attachments:cancel` / `reveal` / `clear-downloads` 三个桩通道接通；附件页「下载中」筛选按管理器进行中 id 查库。手动记录保留 20 条，预取完成即丢 |
| 2026-12-09 | 附件分段下载落地（进度真实可见）：`sync/attachment.rs` 先取 `BODYSTRUCTURE`，按「库里 part → 文件名（含 RFC 2047 解码）→ Content-ID → 唯一附件」定位 part，再用 `BODY.PEEK[part]<start.len>` **2 MB 窗口**分段取回、逐段推 `attachments:progress`；part 正文按 `BODY[part.MIME]` 头 + mailparse 解码传输编码。匹配不到时回退整封分段取回（仍保留 30 MB 上限），匹配到则单附件上限放宽到 48 MB——实测 31.5 MB 附件（整封 >30 MB）可下载，JPEG/MP4 落盘字节与库内大小一致，取消在第一段后即可中止且不落盘 |
| 2026-12-09 | 附件下载连接池与重试：新增 `sync/download_session.rs`——每账户一条**下载专用**连接，与同步 / 正文连接隔离，附件不再每下一个就登录一次（实测连下两个附件只有一次 `[attach] … 建立下载连接`）。网络类错误自动重试 2 次（重试前把已完成进度归零再从头取）。`sync:reconnect` 不再是桩：丢弃同步与下载两个连接池后立即跑一轮该账户同步；`accounts:update` 在连接参数（邮箱 / 主机 / 端口 / 安全 / 用户名 / 密码）变化时同样丢连接，`accounts:remove` 一并清理 |
| 2026-12-09 | 新邮件附件预取接通：`sync/prefetch.rs` 串行队列——增量同步的新邮件按 UID 反查 id（`messages::ids_by_uids`），正文未落库的登记 `pending`，正文链写库后由 `body_saved` 入队；worker 按 `attachmentPrefetch` / `attachmentPrefetchMaxMb`（0 = 不限）逐个调 `download::prefetch_one`，复用下载连接池。实测发一封带 1×1 PNG 的测试邮件：正文落库后自动缓存附件（`cached_at` 有值、68 字节落盘） |
| 2026-12-09 | 附件 MIME 兜底：part 缺 `Content-Type` 时 mailparse 返回 `application/octet-stream`，新增 `attachments::infer_mime` 按扩展名推断（图片 / PDF / Office / 压缩包 / 音视频），正文解析写库时应用；预览对存量 octet-stream 行同样兜底，修复图片附件被误判为「只有图片可以预览」 |
| 2026-12-09 | 附件断流续传：分段下载改为「已收字节保留 + 窗口对半缩小 + 新连接从断点续传」——单次下载最多续传 4 次（窗口 2 MB → 1 MB → 512 KB → 256 KB），不再从 0 重下；整封回退路径同样支持。取消仍在每段取回前生效；实测正常分段下载不受影响 |
| 2026-12-09 | 正文链设置接通：`bodyConcurrency`（1–6）把一批正文拆成单封任务按 worker 轮转——worker 0 用主连接，其余用新增的 `sync/body_session.rs` 连接池（每账户按序号复用）；`bodyPrefetchDays > 0` 时只补最近 N 天，剩余量与进度用同一天数口径，更早的点开时再懒加载。实测：清空 8 封最近 + 1 封 10 天前的正文，`days = 7` 只补回最近的、旧信保持空白；改回 0 后旧信自动补回；5 并发时日志出现正文连接 #1–#4 |
| 2026-12-09 | IDLE 落地：`sync/idle.rs` 每账户一条连接（独立线程）SELECT 收件箱后进入 IDLE，`wait_with_timeout(29 min)` 保活、断开 15 s 重连；`MailboxChanged` 去抖 800 ms 后调 `sync_inbox` 走常规增量。IDLE 只负责「叫醒」，收信/落库/事件仍复用 fetch，避免出现第二套同步逻辑。QQ 不主动推，60 s 轮询保留 |
| 2026-12-09 | 正文后台链落地：`sync/bodies.rs` 每批 8 封按 `sent_at DESC` 补 `body_text / body_html` 都为空的邮件，逐封 `BODY.PEEK[]` 解析落库；每批推 `bodies {done,total,finished}`，并按文件夹推 `messages {bodiesDone}` 触发列表摘要刷新；整批失败退避 30 s，手动同步期间让路。未做 Electron 的多连接分块并行，先保证正确性与服务端压力可控 |
| 2026-12-09 | 历史回溯落地：`sync_folder` 首次同步（`last_synced_uid <= 0` 或 UIDVALIDITY 重置）改为只拉首屏窗口——收件箱按设置 `pageSize`（20–1000），其他文件夹 200，起点 `max(1, uidNext - 1 - limit + 1)`；增量轮次仍是 `游标 + 1`。`sync/backfill.rs` 后台每轮处理一个文件夹的一批（500 封），按 `backfill_uid` 往前翻、每批落库后推进，`< 1` 或本地封数追平 `EXISTS` 时标 0 完成，并推 `backfill` 进度事件；UIDVALIDITY 变化时让路给常规同步 |
