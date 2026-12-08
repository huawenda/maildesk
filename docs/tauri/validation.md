# 环境与验收

> 这份文档记录**环境事实**与**验收方法**，随公司网络/机器变化而更新；
> 设计细节在 `README.md` 与 `sync-port.md`，行为口径在 [docs/sync.md](../sync.md)。

## 1. 环境矩阵

| 环境 | 用途 | 已知事实 | 待确认 |
| --- | --- | --- | --- |
| 开发机（本机） | 日常开发、UI 验收 | Windows 11，Electron 版表现正常 | WebView2 版本、是否有硬件加速 |
| 公司云虚拟机（VDI） | 最终使用环境 | **云虚拟机、性能较弱**（用户实测）；邮箱为 `143 + STARTTLS + 忽略证书` | 是否无 GPU、可用内存/CPU 核数、磁盘类型、WebView2 是否存在及版本 |
| QQ 邮箱 | 开发期功能测试 | `imap.qq.com:993`，隐式 TLS，**校验证书**，需授权码 | — |

检测方法（在 VDI 上执行一次，结果写回本表）：

- GPU / 硬件加速：`dxdiag` 的「显示」页；或任务管理器的「GPU」列是否为空；
- WebView2 版本：注册表 `HKLM\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}` 的 `pv`；
- 内存 / CPU：任务管理器「性能」页；
- 磁盘：数据库与附件缓存目录所在卷是否为本地磁盘（写入 100 MB 测试文件计时即可粗略判断）。

两个账户都必须通过：**QQ 是开发期日常测试基线，公司账户是验收基线**。

## 2. S0 冒烟（M0/M1 完成即可做，用 QQ）

| 步骤 | 通过标准 |
| --- | --- |
| 1. 连接 | 993 隐式 TLS + 校验证书 + 授权码登录成功；错误密码返回 `auth:` 前缀错误 |
| 2. 文件夹 | `LIST` + `STATUS` 返回的封数/未读与现有版本一致 |
| 3. 取一封 | 头部、`BODYSTRUCTURE`、正文、内联图都能落库；列表摘要非空 |
| 4. 大附件 | 20 MB 附件下载成功；中途断网后重试成功；**取消后立刻重试能重新开始**（不得留下「失败」项） |
| 5. IDLE | 保持连接 30–60 分钟，期间发一封测试信，记录「感知延迟」；同时确认 60 s 轮询能在 IDLE 失效时兜底 |
| 6. 重启 | 退出后重启，游标续传、不重复拉已收邮件 |

## 3. 公司账户冒烟（M3 完成后）

| 步骤 | 通过标准 |
| --- | --- |
| STARTTLS | 143 明文 → `STARTTLS` → 握手成功；**不允许**静默退回明文 |
| 忽略证书 | 打开「不校验证书」后能连通；关闭后应失败（证明确实走了校验） |
| 收信 | 增量同步、对账、正文补齐均正常 |
| 附件 | 分段下载在网关下稳定（窗口 2 MB，失败对半缩小） |
| 会话回收 | 空闲 5–10 分钟后仍能同步（或重连后自动恢复），日志里能看到重连记录 |

## 4. 性能基线（弱机结论依赖它，必须记录数字）

| 指标 | 采集方法 | 记录格式 |
| --- | --- | --- |
| 冷启动 → 可交互 | 秒表/日志打点 `boot` → 首帧 | 秒 |
| 空闲内存 | 任务管理器：Rust 主进程 + 所有 `msedgewebview2` 进程之和 | MB（对比 Electron 全部进程之和） |
| 同步峰值内存 | 收 500 封 + 补正文期间峰值 | MB |
| 切文件夹耗时 | 点击到列表落地 | ms |
| 滚动帧率 | WebView2 DevTools Protocol 的 rAF/Performance 采样 | p95 帧耗时 / 长帧数 |
| 包体 | 安装包与便携包 | MB |
| WebView2 版本 / GPU | 注册表 `pv` / `dxdiag` | 版本号 + 是否硬件加速 |

对比对象：当前 Electron 版本在**同一台 VDI** 上的数据。没有基线数字，不判定「更快」。

## 5. 渲染一致性比对

WebView2 版本不可控，因此固定一组样例邮件做像素级比对（Electron 版 vs Tauri 版，同机同窗口尺寸）：

1. 营销邮件（表格 + 媒体查询 + 多列）；
2. 银行账单（内联样式 + 定宽版式）；
3. 内嵌 `cid:` 图片邮件；
4. 长引用线程（折叠块）；
5. 超宽邮件（验证「适配宽度」开关）。

同时记录两台机器的 `WebView2 版本`，并在 README 的「已知风险」中维护**最低支持版本**。

### 5.1 浏览器能力专项（渲染层依赖的 Chromium 特性）

| 能力 | 用在哪 | 验证方法 | 不支持时的降级 |
| --- | --- | --- | --- |
| `document.startViewTransition` | 页签切换交叉淡入（React `ViewTransition`） | 切页签观察是否瞬切 | 自动降级为无动画，不算缺陷 |
| `app-region: drag` / `no-drag` | 标题栏拖动区、按钮排除区 | 拖标题栏能移动窗口、点按钮不拖窗 | 宿主侧 `startDragging()` + CSS 命中区替代（M0 实测：WebView2 的 CSSOM 能读出 `drag`/`no-drag`，真实拖动仍需目测） |
| iframe `srcdoc` + `allow-same-origin` 的 `contentDocument` | 阅读器正文测量、右键、快捷键转接 | 打开 HTML 邮件，正文高度自适应、右键菜单可用 | 改用本地临时文件 + 映射域名（改动较大，优先避免） |
| `backdrop-filter` | 侧栏/标题栏/菜单材质 | 目视有模糊、无白块 | 低性能模式下关闭（`validation.md` §7） |
| 剪贴板 / 文件对话框 | 复制路径、保存附件 | 实际调用一次 | 由 Rust 侧插件兜底 |

## 6. 里程碑验收清单

| 阶段 | 验收项 |
| --- | --- |
| M0 | 窗口可显示、HMR 可用、`app:*` / `window:*` 通道通（`settings:*` 暂返回默认值）；64 通道集合校验通过 |
| M1 | 建库、迁移 v1–v17、列表分页、搜索（FTS + bm25）与现状一致；**数据目录指向 `%APPDATA%\maildesk`，老库直接可见**；旧凭据若是跨环境 DPAPI blob（本机主密钥解不开）需重填一次并保存；Tauri 写回 `v10` + DPAPI，实测可解 |
| M2 | 附件缓存目录、LRU、删除本地副本、唯一副本保护已通过本地验证；20 MB 下载 / 断网重试等 M3 连接层接入后补测 |
| M3 | §2 与 §3 两组冒烟全通过；`sync-port.md` 行为清单逐条勾选 |
| M4 | 托盘、通知、无边框窗口、单实例、日志轮转与现状功能对照无缺口 |
| M5 | §4 基线不劣于 Electron；§5 渲染比对通过；打包产物可安装可运行 |

## 7. 弱机优化项（M5 必须评估）

无 GPU 的 VDI 上，这些比换后端更影响观感：

- 禁用或降级 `backdrop-filter`（当前 `macos.css` 有 16 处）；
- 关闭 View Transition 与装饰性动画（`prefers-reduced-motion` 已有部分处理，需补「低性能模式」）；
- 关闭一切不需要的浏览器特性：拼写检查、自动填充建议、平滑滚动等（Electron 侧已确认可关，WebView2 侧按同一口径核对）；
- 降低列表 `overscan` 与默认 `pageSize`；
- SQLite：`WAL` + `synchronous=NORMAL`；数据库与附件缓存放在本地盘，并加入杀软排除项。

## 8. 回退标准

出现以下任一情况，暂停迁移、留在 Electron：

1. 公司账户的 STARTTLS + 忽略证书无法稳定连通；
2. 20 MB 附件在网关下无法稳定下完（重试 5 次内失败）；
3. IDLE + 轮询组合仍无法及时感知新邮件（> 3 分钟）；
4. 目标机器没有可用的 WebView2，且无法通过部署解决；
5. 渲染比对出现影响阅读的版式差异且无法用最低版本策略规避。

## 9. 变更记录

| 日期 | 变更 |
| --- | --- |
| 2026-12-08 | 初版：环境矩阵、QQ 冒烟（6 项）、公司账户冒烟、性能基线指标、渲染比对样例、里程碑清单、弱机优化项与回退标准 |
| 2026-12-08 | 复审：GPU/内存/磁盘从「已知事实」降为「待确认」并补检测方法；基线新增 WebView2 版本与硬件加速；M1 验收加入「数据目录复用 + 免重登」 |
| 2026-12-08 | M0 实测（Rust 1.99 / Tauri 2.13 / WebView2）：页面渲染正常、无 console 报错；`app:info` / `settings:get` / `app:log-path` / `app:chrome` / `window:*` 通；最大化事件 `window:state` 往返正常；事件分发器与 5 个事件通道的注入实现一致；未迁移通道按 `internal:` 拒绝。标题栏真实拖动、View Transition 仍待目测 |
| 2026-12-08 | M1 实测：老库（v17）直接打开，读 QQ 账户 1 个、文件夹 12 个（收件箱 278 封）、正文 1447 字 + HTML 7394 字符、附件页 17 条、归档规则沿用库内值；FTS 与 scope LIKE 搜索命中；`settings:set` 写库后读回一致。凭据实测：库内旧密文是 246 字节裸 DPAPI blob（无 `v10`），属于另一环境的主密钥，本机用户 / 机器 scope 都解不开；在 Tauri 里重填并保存后写回 `v10` + DPAPI（249 字节），诊断 `decrypt=OK`，随后全量同步 11 个文件夹 0 错误 |
| 2026-12-08 | M2 本地实测：附件 17 条 / 已缓存 12 条（251 MB，低于 1 GB 上限）；唯一副本（归档邮件的 `mail.eml`）删除被拒；未缓存附件打开/保存返回 `network:` 提示；非图片预览与缺失文件定位按预期拒绝；阅读器 chip 的 `cachedAt` / `part` 正常 |
| 2026-12-08 | M3 连接层实测（`imap` crate 2.4.1 + native-tls）：QQ `imap.qq.com:993` 隐式 TLS 能完成握手并进入登录（错误密码返回 `auth`）；`tls-insecure` 路径同样可用；`143` 在本机网络 TCP 超时（未验证 STARTTLS 升级，待公司网络复测）；DNS 失败归类 `network`。`folders:scan` 接线正确：读不到凭据时返回 `auth`，未知账户返回 `not-found` |
| 2026-12-08 | M3 收信实测：首次真实同步从 QQ 拉回 282 封 header（收件箱 281、测试1 1），主题 RFC2047 解码、发件人、已读、时间正确；本地归档 160 封未受影响。两个踩坑：① `Session::list(None, None)` 是 `LIST "" ""`，只返回根层级，配合「清理服务器已删文件夹」误删过本地缓存，已改为 `list(Some(""), Some("*"))` 并加「结果无 INBOX 就不清理」护栏；② `SELECT "INBOX"` 在 QQ 上返回 NONEXISTENT，裸名不加引号才正常（含空格的名称仍需引号，`Sent Messages`/`Deleted Messages` 仍待排查） |
| 2026-12-08 | UI 实测（CDP 操作真实窗口）：发件人显示名与主题在列表中正确解码（Google / 招商银行信用卡 / flyintPro），分组与未读数正常。为此补齐 modified UTF-7 双向转换（`sync/mailbox.rs`：库存 UTF-8，发命令时编码）与地址显示名 RFC2047 解码；库里已有的 7 条 UTF-7 路径用一次性脚本迁移为 UTF-8。剩余：`Sent Messages`/`Deleted Messages` 选不中、正文与附件未拉、同步状态仍显示「尚未同步」 |
| 2026-12-08 | 正文与状态实测：点开邮件时按 UID 取整封（`BODY.PEEK[]`）并用 mailparse 拆 plain/html/附件元数据落库；Google 安全提醒正文 753 字 + HTML 5834 字，阅读器正常渲染；附件解析用构造 MIME 单测覆盖。`sync:status` 改为 managed state，手动同步后返回 `idle + lastSyncAt`，左下角显示「已同步 · 刚刚」 |
| 2026-12-08 | 崩溃与别名排查：`ipc_request` 改为 async（同步命令在主线程执行会卡窗口）；扫描不再逐个 `STATUS`（连续命令会触发 imap 的 tag 断言 abort）。对照 imapflow 源码确认它对 `Sent Messages` 也只发 quoted string，**原项目同样同步不到这两个箱子**；实测 QQ 认 `Sent`，补别名重试（`Sent Messages→Sent`、`Deleted Messages→Trash/Deleted Items`）后 11 个文件夹全部成功，新增 14 + 6 封，0 错误 |
| 2026-12-08 | 附件下载实测：`sync/attachment.rs` 在未缓存时整封取回并按文件名 / Content-ID 提取，写 `<messageId>/<attachmentId>/<文件名>`（先 `.part` 再改名）并回写 `cached_at`；打开 / 预览 / 保存 / 批量保存都会先补下载。实测已发送邮件里的 `IMG_20261025_212956.jpg`（3.98 MB）下载成功、文件落盘、`cachedAt` 更新；附件提取带单测 |
| 2026-12-08 | 轮询实测：`sync/watcher.rs` 启动 5 秒后先同步一轮收件箱，之后每 60 秒一次；手动同步（connecting/syncing）期间自动跳过。日志多轮 `{"added":0,"errors":[],"folders":1}`，`sync:status` 保持 idle + lastSyncAt，UI 显示「已同步 · 刚刚」。IDLE 尚未实现，目前新邮件最多延迟 60 秒 |
| 2026-12-08 | 对账实测：每 3 轮轮询（约 3 分钟）对收件箱执行一次 `UID FETCH 1:* (UID FLAGS)`，与本地 UID 索引比对，删除服务器已不存在的行、对齐服务器侧的已读/星标。首轮日志 `{"flags":3,"removed":0}`。为不回滚本地已读（尚无上行 STORE），对账只做「服务器已读/星标 → 本地」的正向对齐 |
| 2026-12-08 | 上行推送实测：`sync/store.rs` 把已读/星标变更按文件夹分组后 `UID STORE ±FLAGS.SILENT` 回服务器，失败不阻断本地。实测把「tiamobit@gmail.com 的安全提醒」标已读，日志 `[store] 已推送 1 封：+FLAGS.SILENT (\Seen)`，本地 `isRead = true` |
| 2026-12-08 | 删除实测：`sync/mutate.rs` 默认 `COPY` 到垃圾箱 + `STORE +FLAGS.SILENT (\\Deleted)`，永久删除额外 `UID EXPUNGE`；本地账户直接删行（附件随外键级联）。实测删除「已删除」里的一封「Hear the latest NVIDIA news live from GTC」，文件夹 6 → 5，返回 `{deleted:1,failed:0}` |
