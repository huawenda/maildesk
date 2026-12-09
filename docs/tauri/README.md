# MailDesk × Tauri 迁移总览

> 状态：**迁移期（分支 `experiment/tauri`）**。`experiment/cupertino-theme` 上的 Electron 版本仍是
> shipping truth（`docs/PRD.md`、`docs/sync.md`、`docs/data-model.md` 都按它描述）。
> 本目录只写「Tauri 版怎么对应」，切换完成后合并回正式文档并删除本目录。

## 1. 为什么迁

出发点是**公司电脑是云虚拟机（VDI）**，性能弱。收益与取舍写在前面，避免越走越偏：

| 收益 | 说明 |
| --- | --- |
| 不再自带 Chromium | 复用系统 WebView2（Edge 同内核），安装体积与磁盘占用明显下降 |
| 去掉 Node 主进程 | 后端换成 Rust，常驻内存少一档；解析可多线程 |
| 启动更快 | 省掉 Electron 冷启动的一部分开销 |

明确接受的代价：

- **WebView2 版本不可控**：不同机器渲染可能有细微差异 → 用「最低支持版本 + 固定样例比对」兜底（见 `validation.md`）；
- **同步链路重写**：`src/main` 约 9.7k 行全部换语言重实现，`docs/sync.md` 里的行为必须逐条对齐（见 `sync-port.md`）；
- **无 GPU 的 VDI 上，界面合成成本与语言无关**：模糊、动画这类开销要单独治理，换栈不解决。

非目标：移动端、多语言、发信/SMTP、Exchange/Graph。

## 2. 两个必须同时支持的账户形态

开发期日常用 QQ 邮箱测试；公司账户是验收环境。两者都要能连、能收、能下附件。

| 账户 | 服务器 | 安全 | 证书 | 备注 |
| --- | --- | --- | --- | --- |
| QQ（开发/日常） | `imap.qq.com:993` | 隐式 TLS | **校验证书** | 用「授权码」登录，不是 QQ 密码；`security = "tls"` |
| 公司（验收） | `<host>:143` | **STARTTLS** | **不校验证书** | 网关自签/中间人，`security = "starttls-insecure"`；登录名可能不是邮箱地址 |

两条硬要求：

1. 143 明文连接后必须**强制升级** STARTTLS（不能机会式、不能静默退回明文）；
2. 忽略证书时同时忽略链与主机名，等价于 Node 的 `rejectUnauthorized: false`；该选项只能在账户级别显式开启，
   界面文案保持「STARTTLS（不校验证书）」，并在日志里打一条 warn。

## 3. 里程碑与完成定义

| 阶段 | 内容 | 完成定义（DoD） |
| --- | --- | --- |
| M0 骨架（已完成） | Tauri 2 窗口 + 现有 Vite/React 跑起来 + 通道桥骨架 | 窗口能显示、前端 HMR 可用、`app:*` / `window:*` 通道通；`settings:*` 先返回默认值（接库在 M1）；64 通道映射表校验通过 |
| M1 数据层（已完成） | `rusqlite`（bundled + fts5）+ 迁移 v1–v17 + 读写层 | QQ 账户能建库、列表分页、搜索（含 FTS 排序）与现状一致；**老库直接可见**；旧凭据若是跨环境 DPAPI blob（本机主密钥解不开），首次连接时提示重新输入并保存（见 §6 第 5 条） |
| M2 附件（本地部分已完成） | 缓存目录、流式落盘、LRU、删除本地副本、唯一副本保护 | 20 MB 附件下载成功、断网重试成功、删除本地副本与保护逻辑一致（**下载/重试依赖 M3 的连接层，届时补齐**） |
| M3 同步（功能已完成，待公司账户验收） | 连接、收信、正文、附件、对账、回溯、归档、本地账户 | QQ 与公司账户都能收信；`docs/sync.md` 行为清单逐条勾选通过。**已完成连接、扫描、收信、正文与附件下载、同步状态、收件箱轮询、3 分钟对账、已读/星标上行、删除邮件、移动 / 复制、归档（立即执行 + 6 小时自动检查）、文件夹批量操作、历史回溯、正文后台补齐、IDLE（标准 IMAP 秒级感知，QQ 仍靠 60 s 轮询兜底）；公司账户 STARTTLS 冒烟待验** |
| M4 集成（已完成，已验收） | 托盘、通知、无边框窗口、单实例、日志轮转、窗口状态记忆、关闭到托盘 | 与现有版本功能对照表无缺口。已完成无边框窗口、单实例、窗口状态记忆、托盘（显示 / 立即同步 / 退出）、关闭到托盘、新邮件通知与日志轮转；托盘图标跟随系统深浅色；2026-12-09 用户肉眼验收通过 |
| M5 验收 | 冒烟、性能基线、渲染比对、打包 | `validation.md` 全部通过 |

每阶段独立可回滚：`lib/ipc` 只从注入层取 `window.mail`——Electron 由 preload 注入，WebView2 由宿主脚本注入
**同名对象**，因此两套后端可并行存在、随时回滚，直到 M5。

## 4. 目录约定（建议）

```
src-tauri/
  Cargo.toml
  tauri.conf.json
  capabilities/        前端可用能力（M0 只有 core:default）
  src/
    main.rs            窗口、托盘、单实例、通道注册
    bridge.rs          JS ↔ Rust 消息协议（Tauri invoke + eval 事件推送）
    ipc.rs             通道表 + ipc_request 分发（对应 src/main/ipc）
    env.rs             数据目录（显式复用 %APPDATA%\maildesk）
    injected.js        注入 window.mail（等价 Electron preload）
    db/                连接、迁移、查询（对应 src/main/db）
    sync/              连接、收信、正文、附件、对账、回溯、归档（对应 src/main/sync）
    attachments.rs     缓存目录、LRU、缓存标记补扫（对应 src/main/attachments.ts）
    attachments_export.rs 保存 / 预览 / 打开 / 批量保存 / 定位 / 删除本地副本
    security.rs        凭据（v10 + DPAPI；跨环境 blob 解不开时回退 LocalMachine，仍失败则提示重填）
```

前端保持 `src/renderer` 不变；只把 `src/renderer/src/lib/ipc.ts` 注入的后端实现换成 WebView2 桥。

**数据目录必须显式复用现有路径**：数据库 `%APPDATA%\maildesk\maildesk.db`、附件缓存 `%APPDATA%\maildesk\attachments`、
日志 `%APPDATA%\maildesk\logs`。Tauri 的 `app_data_dir()` 按 bundle identifier 生成**新目录**，直接用它会出现
「升级后账户/邮件全没了」的假象——Rust 侧自己拼 `APPDATA\maildesk`，不要依赖框架默认值。

### 4.1 主进程模块映射（`sync/` 之外的部分）

| TS | Rust | 备注 |
| --- | --- | --- |
| `index.ts` | `main.rs` | 窗口、单实例锁、窗口状态 `window-state.json`、关闭到托盘 |
| `ipc/index.ts` | `ipc.rs` + `bridge.rs` | 64 通道分发与入参校验 |
| `env.ts` | `env.rs` | dev/prod 判定、环境变量 |
| `log.ts` | `log.rs` | `tracing` + `tracing-appender`，5 MB 轮转 |
| `tray.ts` | `tray.rs` | 托盘图标、菜单、新邮件通知、点击跳转（`notify:open`） |
| `security/credentials.ts` | `security.rs` | `v10` + DPAPI 加解密；Electron 45 的 App-Bound 密文无法复用（§6.5） |
| `attachments.ts` | `attachments.rs` | 缓存目录、`streamToFile`、LRU 1 GB、按邮件清理 |
| `attachments-export.ts` | `attachments_export.rs` | 保存 / 预览 / 打开 / 批量保存 / 定位 / 删除本地副本 |
| `net/probe.ts` | `net/probe.rs` | 「测试连接」= verifyOnly 登录，**必须与同步共用连接参数** |
| `db/**` | `db/**` | `accounts` / `folders` / `messages` / `attachments` / `settings` / `archive` / `schema` |
| `dev/capture.ts`、`dev/selftest.ts` | **不迁移** | Electron 专用截图与自检；Tauri 侧用 CDP 采样，验收见 `validation.md` |

### 4.2 Tauri 插件与系统集成

| 能力 | 方案 |
| --- | --- |
| 打开外链 / 在资源管理器定位 | `tauri-plugin-opener`（对应 `app:open-external`、`attachments:locate`） |
| 复制文件路径 | `tauri-plugin-clipboard-manager` |
| 保存/选目录对话框 | `tauri-plugin-dialog`（对应 `attachments:save`、`save-all`） |
| 通知 | `tauri-plugin-notification`（须与托盘行为一致，不再走 Electron `Notification`） |
| 单实例 | `tauri-plugin-single-instance` |
| 托盘 | `tray-icon` 特性 + 菜单 |
| 窗口状态记忆 | 自己读写 `window-state.json`，**格式与现有字段兼容**（`x/y/width/height/maximized`，最大化存 `getNormalBounds` 等价物） |
| 无边框窗口 | `decorations: false` + `startDragging()`；渲染层现有的 `-webkit-app-region: drag/no-drag` 需要 WebView2 的 Non-Client Region 支持 |
| Tauri v2 权限 | `capabilities` 里显式声明用到的插件权限与 `core:window` 能力（M0 先最小集合） |

开发/生产加载方式：`devUrl` 指向 `http://localhost:5173`（沿用现有端口，保留 HMR），
生产用虚拟主机名把 `out/renderer` 映射成 `https://app.local`，不要用 `file://`（避免跨域与 CSP 差异）。
迁移期 **不改** `package.json` 的 `main`（仍指向 Electron），Tauri 在 `src-tauri/` 独立构建，前端目录共用。

Tauri 的 dev server 由 `vite.tauri.config.ts` 提供（`npm run dev:tauri`，`beforeDevCommand` 自动拉起）：
它与 `npm run dev`（electron-vite）**互斥**，不要同时开——M1 起两个进程会同时写同一个 SQLite。
启动只跑 `npm run tauri dev`。

## 5. 文档与契约原则

- **TS 侧仍是唯一事实来源**：`src/shared/types.ts`、`src/shared/channels.ts`、`src/shared/errors.ts` 不动；
  Rust 侧只做镜像，`ipc-contract.md` 只写映射规则与不变量，不复制字段清单。
- **本目录不复制 PRD**：行为规格一律链接 `docs/PRD.md`，避免两份漂移。
- **迁移期不改 canonical 文档**：`AGENTS.md` / `PRD.md` / `sync.md` / `data-model.md` / `pitfalls.md` 保持描述
  Electron 版本；切换时统一改写。
- `npm run check:docs` 目前校验 TS 侧 `channels.ts ↔ ipc/index.ts` 与文档链接；**它不扫描本目录**，
  所以本目录的链接与路径需要人工保持正确。Rust 侧 command 对齐校验在 M0 阶段补一个脚本
  （见 `ipc-contract.md` §9）。

## 6. 已知风险

1. STARTTLS 在 Rust IMAP 库里的接线方式（原生支持程度不一，需在 M3 前先用最小原型验证）；
2. 分段下载的「网关掐流」行为要在公司网络复测（参数本身不变，客户端读 literal 的方式变了）；
3. IDLE 的兜底策略必须原样搬（QQ 不主动推 + 网关回收空闲会话），否则症状是「能连上但新邮件不出现」；
4. WebView2 运行时在受管控镜像里可能缺失或被限制版本；
5. **凭据兼容（M1 已实测，结论修正）**：库内残留的 Electron 凭据实测是 **246 字节裸 DPAPI blob**
   （无 `v10`），来自另一个环境（另一台机器 / 另一个 DPAPI 主密钥），本机在用户与机器 scope 下都解不开；
   Electron 45（Chrome 156）的 `safeStorage` 已改用 App-Bound（`v10` + 约 44 字节短包），同样无法跨 exe 复用。
   因此首次连接时需要**重新输入一次密码并保存**（QQ 授权码本身不变）。Tauri 写回 `v10` + DPAPI，
   实测可解、重启后仍可用；回滚到 Electron 同样需要重登。

## 7. 变更记录

| 日期 | 变更 |
| --- | --- |
| 2026-12-08 | 建立迁移文档：总览、同步移植规格、IPC 契约、环境与验收四份；确定 `experiment/tauri` 分支与 M0–M5 里程碑 |
| 2026-12-08 | 复审对齐代码：补「数据目录必须复用 `%APPDATA%\maildesk`」「凭据继续用 DPAPI、不换 keyring」；把「双后端可切换」改为「`lib/ipc` 从注入层取 `window.mail`」；M1 完成定义加入「老库可见 + 免重登」 |
| 2026-12-08 | M0 落地：`src-tauri/`（Cargo + tauri.conf + capabilities）、`ipc.rs` 单一入口分发、`injected.js` 注入 `window.mail`、`vite.tauri.config.ts` 独立 dev server；`npm run check:tauri` 校验 64 通道三边一致；Tauri 窗口用 CDP 验证渲染、`app:*`/`window:*`、事件分发均通 |
| 2026-12-08 | M1 落地：`rusqlite` 打开老库（`%APPDATA%\maildesk\maildesk.db`）并执行 v1–v17 迁移；账户 / 文件夹 / 邮件列表与详情 / 搜索（FTS + scope LIKE）/ 设置读写 / 附件列表 / 归档规则与预览全部接通，CDP 实测读到 QQ 账户 1 个、收件箱 278 封、搜索命中、正文与附件元数据；**凭据实测为 App-Bound 密文，免重登目标不可达**，改为重登一次 |
| 2026-12-08 | M2 本地部分落地：缓存目录 `<APPDATA>\maildesk\attachments\<messageId>\<attachmentId>\<文件名>`、LRU 1 GB（保护归档邮件）、启动补扫 v11 前的缓存标记；删除本地副本带唯一副本保护，打开/预览/定位/保存均按缓存文件工作。实测 17 条附件、12 条已缓存、锁定项删除被拒；流式下载与重试等 M3 连接层 |
| 2026-12-08 | M3 移动 / 复制接通：`messages:move` / `messages:copy` 走同账户 `UID COPY`（目标名按别名候选逐个尝试），移动 = COPY + `\Deleted` + `UID EXPUNGE` 并删本地行与缓存；返回值按契约分开（`{moved}` / `{copied}`）。目标文件夹补一次增量同步放在后台线程重试，兼容 QQ 新副本在新连接里延迟可见（见 `validation.md` §2） |
| 2026-12-08 | M3 归档执行接通：`archive:run` 按规则挑候选，正文与附件先落本地、确认齐全才删服务器副本，再写 `archived_at` 并搬进本地收件箱（合成负 UID）；`sync/watcher.rs` 每 6 小时检查一次自动归档（规则关闭或距上次不足 1 小时跳过） |
| 2026-12-08 | M3 文件夹批量操作接通：整箱已读（服务端一次 `STORE 1:*`）、移到已删除（复用 `move_or_copy`，本地文件夹纯 SQL 搬移）、永久清空（`STORE` + `EXPUNGE` 后换新连接复查 `EXISTS` 归零才清本地）。批量 `UID EXPUNGE` 后不再发 `LOGOUT`，避免 QQ 延迟响应撞 imap tag 断言 |
| 2026-12-09 | M3 历史回溯接通：首次同步（含 UIDVALIDITY 重置）只铺首屏窗口（收件箱按 `pageSize`，其他箱 200），更早的历史由 `sync/backfill.rs` 按 `backfill_uid` 游标每批 500 封往前补；游标 `< 1` 视为到底，本地封数追平服务器 `EXISTS` 时直接标完成；每批推 `backfill` 进度事件 |
| 2026-12-09 | M3 正文后台链接通：`sync/bodies.rs` 按「最近优先」每批 8 封补缺正文，实时推 `bodies` 进度，每批结束推 `messages { bodiesDone }` 让列表刷新摘要；整批失败（超 30MB / 服务端拒绝）退避 30 s 再试，手动同步期间让路 |
| 2026-12-09 | M3 IDLE 接通：`sync/idle.rs` 每个 IMAP 账户一条独立连接监听收件箱（每 29 分钟重发 IDLE 保活，断开 15 s 重连），收到 `MailboxChanged` 后去抖 800 ms 触发收件箱增量同步；QQ 不主动推，60 s 轮询继续兜底 |
| 2026-12-09 | M4 第一批：`tauri-plugin-single-instance` 单实例唤起已有窗口；`window_state.rs` 记忆位置 / 尺寸 / 最大化（600 ms 节流写 `%APPDATA%\maildesk\window-state.json`）；`tray.rs` 托盘图标（编译期嵌入 `resources/tray.png`）+ 菜单「显示主窗口 / 立即同步 / 退出」；关窗默认收进托盘，只有托盘「退出」才结束进程 |
| 2026-12-09 | M4 第二批：`log.rs` 写 `%APPDATA%\maildesk\logs\main.log`（与 Electron 相同的本地时间格式，超过 5 MB 在启动时轮转为 `main.log.1`），同步失败 / 回溯 / 归档 / IDLE 断开 / 通知失败改走日志；`tauri-plugin-notification` 接通新邮件通知——只有收件箱**增量**收到新邮件时弹「新邮件 · 发件人 · 主题」，首次同步 / 回溯 / 正文补齐不提示 |
| 2026-12-09 | 同步加固第二轮：对账扩展为「3 分钟收件箱 + 15 分钟全部启用文件夹」，覆盖服务器侧删除与已读/星标对齐；失败箱子整轮结束后用新连接重试一次；连接池建立连接写日志便于排查登录频率 |
| 2026-12-09 | 同步提速：`sync/session.rs` 每账户常驻连接（轮询 / 正文 / 回溯 / 对账 / 星标共用，不再逐动作登录）；同步后按 UID 列表补回「服务端有、本地缺」的行（修复永久删除后游标越过旧邮件、数量永远对不上的问题）；IDLE 触发同步加 60 秒冷却，消除连接风暴 |
| 2026-12-09 | M3 附件下载管理器接通：`sync/download.rs` 维护会话内任务表，`attachments:download` 改后台线程并立即返回，状态 `downloading → done/error/canceled` 推 `attachments:downloads` 全量快照与 `attachments:state`，进度推 `attachments:progress`（开始 0、完成按 `BODYSTRUCTURE` 大小）；`attachments:cancel` 立即标记取消、整封取回后在写盘前放弃；`attachments:reveal` 按 attachmentId 反查定位；`attachments:clear-downloads` 清空已完成记录；附件页「下载中」筛选按进行中 id 查库。手动记录保留最近 20 条，预取完成即丢 |
| 2026-12-09 | M3 附件分段下载：进度不再是 0% 不动——`sync/attachment.rs` 取 `BODYSTRUCTURE` 定位附件 part，用 2 MB 窗口 `BODY.PEEK[part]<start.len>` 分段下载并逐段推进度；正文按 `BODY[part.MIME]` 头解码。匹配不到才回退整封（30 MB 上限），匹配到则单附件上限 48 MB；实测 31.5 MB 附件（整封 >30 MB）可下载，落盘大小与库一致，取消在下一段前生效 |
| 2026-12-09 | M3 附件下载连接池：新增 `sync/download_session.rs`，附件走每账户一条独立常驻连接，与收信 / 正文隔离；连下多个附件不再反复登录（QQ 登录频率敏感）。网络类错误自动重试 2 次并重置进度；`sync:reconnect` 接通（丢同步 + 下载连接后立刻同步），账户参数变更 / 删除账户同步清理连接池 |
| 2026-12-09 | M3 新邮件附件预取：`sync/prefetch.rs` 串行队列接上设置项——增量收到的新邮件若正文未落库先挂起，正文链写库后入队，worker 按 `attachmentPrefetch` 与单附件上限逐个静默下载（复用下载连接池）；实测自寄一封带 PNG 的测试邮件，正文落库后附件自动缓存。另加 MIME 扩展名兜底，修复缺失 Content-Type 的图片附件无法预览 |
| 2026-12-09 | M3 附件断流续传：分段下载保留已收字节，断流后窗口对半缩小并换新连接从断点续传（最多 4 次，2 MB → 256 KB），整封回退同样适用；不再从 0 重下 |
| 2026-12-09 | M3 正文链设置接通：`bodyConcurrency` 拆单封任务多连接并行（worker 0 主连接 + `sync/body_session.rs` 连接池），`bodyPrefetchDays` 限制只补最近 N 天、更早的懒加载；实测 5 并发建立 4 条正文连接、7 天窗口只补回近期正文 |
| 2026-12-09 | M5 启动打点与基线：新增 `startup.rs`（进程启动 / 数据库 / 窗口 / 页面 / 首个 IPC）；release 冷启动 462 ms（窗口 290 ms、页面 365 ms），debug 860 ms，此前 2–8 s 是 CDP 端口就绪时间；release 内存约 448 MB |
| 2026-12-09 | 同步面板补全 + 正文链根因修复：`sync:overview` 补齐 `nextPollAt` / `nextReconcileAt`（watcher 每轮写入）、每个文件夹的 `lastSyncAt` / `busy` / `serverCount`（本次会话快照）；正文链改为同文件夹单会话批量取 16 封——原实现逐封登录会被 QQ 限流，导致「缺正文 197 封」一直不降、进度停在 0 / 197 |
| 2026-12-09 | 修复同步面板与右键菜单：`sync:overview` 由空快照改为真实统计（账户 / 文件夹 / 本地封数 / 未读 / 缺正文），面板不再显示「还没有配置账户」；同步结束状态由 `idle` 改为前端认识的 `idling`（此前时间线显示「状态 → undefined」）；`injected.js` 关闭 WebView2 默认右键菜单（冒泡阶段应用菜单不受影响） |
