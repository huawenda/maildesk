# 测试约定

> 单测只覆盖**不依赖 Electron / IMAP / DOM 布局**的纯逻辑；其余靠手测清单。
> 改纯逻辑（解析、分组、格式化、迁移、搜索、分块）时先补或改测试，再跑 `npm test`。

## 1. 命令

```bash
npm test                                   # vitest 全量（不需要 Electron）
npx vitest run src/main/db/search.test.ts  # 只跑一个文件
npm run typecheck                          # node + web 两侧
```

## 2. 覆盖范围（41 个文件 / 263 例，以 `npm test` 输出为准）

| 文件 | 覆盖 |
| --- | --- |
| `src/main/sync/parse.test.ts` | 地址头解析、RFC2047、cid 归一化、HTML 去标签、base64 / quoted-printable、附件识别与尺寸、内嵌图构建（缺 part / 单图超限 / 整封超限 / 空文件） |
| `src/main/sync/body-chunks.test.ts` | 正文按 50 封切块、大图单独成块、小图与文本合并 |
| `src/main/sync/eml.test.ts` | 本地邮件重建 MIME：RFC2047 中文主题、头注入清理、single part / multipart 附件、base64 往返 |
| `src/main/sync/attachment-tail.test.ts` | 附件「数据收完但流不结束」的收尾判定（大小误差 ≤4、字节超出/未知时不收尾） |
| `src/main/db/statement-cache.test.ts` | 预编译语句缓存：同一 SQL 重复执行结果一致、超过 256 条不同 SQL 清空后仍正确、关闭重开不复用失效语句 |
| `src/main/db/migrations.test.ts` | `user_version` 与 `MIGRATIONS.length` 一致、核心表与 FTS 触发器/同步事实表存在、事务回滚与提交 |
| `src/main/db/sync-state.test.ts` | 同步事实持久化：`pending_flag` 写入/覆盖/重启重载/单条与批量删除；`folder.server_snapshot` 存取；UIDVALIDITY 重置清 modseq/快照并递增 epoch；`sync_pass` 开始/结束、最近记录与每账户保留 300 条；按 UID 的 flags 对齐与 VANISHED 删除（未知 UID、归档行保护）；面板口径的 `folderSyncStates` 与 `recentSyncPassSummaries`（未知模式、对账轮、损坏 JSON、非 noop 优先）；守卫/普通错误的分开清理；悬挂 pass 启动时标中断；清空文件夹时整箱丢弃待推送已读 |
| `src/main/db/schema-ahead.test.ts` | `user_version` 领先于本分支（Electron/Tauri 曾共库）时 `ensureSyncFactsSchema` 仍补上 v18 列/表，并把版本对齐到本分支迁移数；重复打开幂等 |
| `src/main/db/carry.test.ts` | UIDVALIDITY carry：重置前复制正文/已读/星标/附件元数据，按 RFC Message-ID 认领并复用旧 id；无 Message-ID 不进入 carry；clear/prune |
| `src/main/sync/guards.test.ts` | 删除守卫：扫描不完整/空列表/缺失过半拒绝，小文件夹放行，正好一半放行 |
| `src/main/db/pending.test.ts` | 无 UIDPLUS 移动：pending 写入/去重覆盖、按源/目标查询、attempts、删除邮件级联、按账户统计；目标箱插入前认领、重复行合并、`settlePendingMoves` 对账兜底 |
| `src/main/db/resume.test.ts` | 故障注入（数据库层）：FETCH 中途断流只保留已 flush 批次、落库后游标前崩溃重放幂等、批量事务失败整批回滚、UIDVALIDITY carry 跨重启与重复重置、pending_move 跨重启及级联 |
| `src/main/db/first-connect.test.ts` | 添加账户向导落库：v21 给 `account` 补 `sync_days`、按 `enabledPaths` 启用文件夹（未勾选隐藏、`\Noselect` 始终关闭）、发现阶段 STATUS 计数直接进 folder 行、缺省时系统箱默认启用；v22/v23 `first_sync` 的初始化/阶段推进/封数累计/暂停恢复/重复初始化不覆盖/ready 完成时刻与错误清理/账户删除级联 |
| `src/main/db/account-remove.test.ts` | 删除账户：禁止删 `maildesk-local`、级联清邮件/附件/pending_flag、清理 `sync_pass` / `archive:<id>` / `folderCountModes` 残留、保留本地账户、重复删除幂等 |
| `src/main/sync/imapkit.test.ts` | IMAP 协议契约（imapkit 进程内假服务器）：QRESYNC 基线 SELECT 的 flags / VANISHED (EARLIER)、UIDVALIDITY 重置的 BYE 与新 UID 体系、MOVE 有无 UIDPLUS 的 uidMap、服务器断开后的 usable、无 CONDSTORE 能力时的降级 |
| `src/main/sync/plan.test.ts` | 纯决策：UIDVALIDITY 重置、首屏窗口、空箱、QRESYNC/CONDSTORE/full 选择、无新邮件 noop、只有 modseq 变化、无基线、NOMODSEQ、63 位 modseq 字符串比较；`toStoredMode` 的存储口径与「已重建时必须记 reset」 |
| `src/main/db/search.test.ts` | LIKE 的 `%` / `_` 按字面量、中文子串命中、收件人含 cc、时间倒序 |
| `src/main/db/folder-usage.test.ts` | 邮箱管理统计：HTML 优先不重复计纯文本、UTF-8 字节、无正文按「整封 − 附件」估算、附件尺寸叠加（本体 + 附件）、只统计指定账户；`body_bytes` 写入维护与旧行回填 |
| `src/main/db/archive.test.ts` | 自动存档：候选筛选（已读 / 非星标 / 年龄 / 范围 / 已归档排除 / **未启用文件夹排除** / limit）、预览待下载附件、规则默认值与钳制、归档搬进本地收件箱、UIDVALIDITY 重置保留归档行、复制邮件生成新行 |
| `src/main/db/local-folders.test.ts` | MailDesk 本地账户：迁移自带收件箱/已发送、新建文件夹落库排序、同名复用、重命名与重名拒绝、删除连同邮件、默认文件夹不可改名/删除 |
| `src/main/db/attachments.test.ts` | 附件管理查询：只含启用文件夹、状态筛选、中文/`%` 搜索、分页与缓存标记 |
| `src/main/attachments-fs.test.ts` | 附件落盘纯辅助：`safeFilename` 保留字符/空名/截断、`uniquePath` 重名追加 `(1)(2)…` 与无扩展名、`fileExists`、`writeEmptyFile` 原子写 0 字节文件且无 `.part` 残留 |
| `src/main/sync/work-tracker.test.ts` | 在途工作追踪：按组登记/自动移除、drain 等待指定组全部落定（含失败）、不等待其它组、超时返回 false、全组等待与空 tracker |
| `src/main/sync/download-tracker.test.ts` | 下载任务表：开始/结束状态、进度 200ms 节流、手动与预取共用任务、完成/失败记录与 20 条上限、取消与清除 |
| `src/main/attachment-batch.test.ts` | 批量任务：去重与上限、下载跳过/成功/失败/异常继续、目录取消不暂停预取、保存 skipped 归类、删除仅处理本地且可删项、取消中断当前项并恢复预取、并发 busy |
| `src/renderer/src/lib/invalidation.test.ts` | 同步事件 → 界面失效映射：messages 仅新邮件/正文落地才失效对应文件夹、对账有变化才全量失效、folders/archive/recipients 条件失效、其余事件返回 null |
| `src/renderer/src/lib/grouping.test.ts` | 日期 / 体积分组、边界（当天、跨年）、组内排序 |
| `src/renderer/src/lib/format.test.ts` | 列表时间、紧凑时间、完整时间、文件大小、头像色与首字母 |
| `src/renderer/src/lib/attachment-status.test.ts` | 附件展示状态优先级（进行中 / 保存中 / 已保存 / 已缓存 / 失败 / 未下载）；行状态映射（唯一副本已丢失 / 等待重试 / 已跳过） |
| `src/renderer/src/lib/dev-attachments.test.ts` | 附件页分页模拟：总数钳制、237 条按 50 切片与跨页稳定、筛选/搜索语义、排序方向 |
| `src/renderer/src/components/sync/sync-format.test.ts` | 同步状态页纯展示辅助：文件夹标签/回溯/状态/错误文案、扫描轮次映射、状态色阶 |
| `src/renderer/src/lib/attachment-columns.test.ts` | 附件页列宽常量校验与补齐、列宽求和 |
| `src/renderer/src/lib/reader.test.ts` | 阅读器纯逻辑：可预览判定（MIME / 扩展名）、联系人解析与摘要、自己姓名占位补齐 |
| `src/renderer/src/lib/html-body-css.test.ts` | 正文 CSS 辅助：hex/rgb 解析、亮度与对比度、`@import` 与非 data 字体剥离、高度声明剥离、定高阈值、CSP 内容 |
| `src/renderer/src/lib/message-list-cols.test.ts` | 紧凑列表列宽校验与补齐（非法值回落默认、最小宽度钳制、HMR 缺列补齐） |
| `src/renderer/src/lib/attachment-selection.test.ts` | 附件管理页多选：单选 / Ctrl 增减 / Shift 区间（正反与小列表回落）/ 全选 / 刷新后 prune |
| `src/main/db/local-folders.test.ts`（补充） | 按账户归档文件夹：`ensureArchiveFolder` 幂等与隔离、重名后缀、不可重命名、允许删除后重建 |
| `src/renderer/src/lib/live.test.ts` | 系统文件夹顺序、`\Noselect` 容器、`visibleNavList` 过滤、摘要/详情映射、附件类型 |
| `src/renderer/src/lib/ipc.test.ts` | 从 Electron 包装错误里拆 code、错误码人话映射 |
| `src/renderer/src/lib/hotkeys.test.ts` | 快捷键归一化（Ctrl/Meta 统一、Shift/Alt/特殊键）与忽略规则（局部已消费、输入法组词、长按只放行 J/K/↑↓、浮层打开） |
| `src/renderer/src/lib/sync-log.test.ts` | 同步事件时间线：连续 `selecting` 合并为最新一条（不跨账户）、同账户进度保留最新值、0 封进度不入线、`folders` 事件留痕；`syncEventAccountId` 从 `state.status` 或顶层取账户 |

## 3. 硬规则

- **不能 import electron 的模块才能进 vitest**。`src/main/log.ts`、`sync/bodies.ts` 这类会拉 electron-log，
  纯逻辑要抽到不依赖 electron 的文件里：`sync/body-chunks.ts` 就是为此从 `bodies.ts` 拆出来的。
- `sync/parse.ts` 是例外约束：它必须保持纯模块，日志用 `console.warn`，不要改成 `logger`。
- **数据库测试用临时目录**：`mkdtempSync(join(tmpdir(), "maildesk-db-"))` + `openDb(dir)`，
  `afterAll` 里 `closeDb()` 后删目录；绝不碰 `%APPDATA%` 的真实库。
- 渲染层模块如果在顶层读 `window.mail`（如 `lib/ipc.ts`），先 `vi.stubGlobal("window", { mail: {} })`，
  再动态 `import()`；不要在测试文件顶部静态 import 这类模块。
- 造数据用**显式工厂函数**（如 `live.test.ts` 的 `summary()` / `folder()`），不要复制一大坨 fixture；
  `fixtures/messages.json` 只服务 UI 开发，不进单测。
- 断言行为，不断言实现细节（内部函数名、SQL 文本）；迁移测试除外，它必须确认触发器存在。

## 4. 只能手测的部分

- 同步引擎与 IMAP 交互（IDLE、UIDVALIDITY、对账、回溯）；
- 附件下载 / 缓存 LRU / 取消 / 新邮件自动预取（首次同步不触发、增量触发）；
- 同一附件的状态在两处同步：自动预取进行中/完成/失败、手动下载取消，正文 chips 与附件管理页要同时变化（标题栏下载浮层已于 2026-12-04 下线，进行中的传输改用附件页「下载中」筛选查看）；
- 文件夹右键：全部标为已读（服务器 `1:*` + 本地一次 SQL、角标归零）、清空文件夹（确认框、整箱移到已删除、可恢复、失败不动本地）；
- 阅读器 iframe 渲染、`ResizeObserver`、横向滚动；
- 托盘、Toast、窗口控制、打包。

手测前先看 `docs/pitfalls.md` 对应关键词，避免重复踩坑。

### 4.1 IMAP 协议回放（imapkit）

`imapkit`（devDependency，MIT，进程内假 IMAP，Node ≥22）用来在没有真实邮箱时验证协议契约。

**自动测试**：`src/main/sync/imapkit.test.ts`（5 例，随机端口，随 `npm test` 跑）。它不启动 Electron，只驱动真实 `imapflow`：
- QRESYNC 基线 `SELECT` 真的会发 `flags` 与 `VANISHED (EARLIER)`；
- `resetUidValidity` 让已选会话收到 `BYE`，新会话看到新 UID 体系且邮件保留；
- 有/无 `UIDPLUS` 时 `messageMove()` 的 `uidMap` 是否存在（引擎据此决定走 COPYUID 还是 `pending_move`）；
- 服务器断开后 `client.usable === false`，新连接可继续；
- 没有 CONDSTORE/QRESYNC 的服务器上 `highestModseq` 为空、能力不虚报。

**手动回放**（验证界面与完整同步链路）：

```bash
npm run imapkit          # IMAP 127.0.0.1:1143（不加密）+ 控制 API http://127.0.0.1:8143
npm run imapkit:ctl -- sessions
npm run imapkit:ctl -- add INBOX "新邮件"
npm run imapkit:ctl -- flag 1 seen
npm run imapkit:ctl -- move 2 Archive
npm run imapkit:ctl -- expunge 3
npm run imapkit:ctl -- reset-uid INBOX
npm run imapkit:ctl -- kill all
```

无界面跑一遍完整同步链路（临时数据目录，不碰真实库；`selftest.ts` 支持 `MAILDESK_TEST_SECURITY` / `MAILDESK_TEST_USERNAME` 覆盖，默认仍为 TLS）：

```bash
npm run build
MAILDESK_SELFTEST=1 MAILDESK_DATA_DIR=<临时目录>/data \
MAILDESK_SEED_EMAIL=testuser@imapkit.local MAILDESK_TEST_HOST=127.0.0.1 \
MAILDESK_TEST_PORT=1143 MAILDESK_TEST_SECURITY=none MAILDESK_TEST_USERNAME=testuser \
MAILDESK_TEST_PASSWORD=testpass MAILDESK_SYNC_EMAIL=testuser@imapkit.local \
./node_modules/electron/dist/electron.exe . --user-data-dir=<临时目录>/userdata
```

首次保存后首轮会停在 `first_sync` 的 `backfill` 阶段（状态落库，进程退出后不续跑）；要看增量同步需等后台回溯把 `first_sync` 标成 `ready`（或临时清掉该行）再跑一次。

在 MailDesk 里添加账户：宿主 `127.0.0.1`、端口 `1143`、加密「不加密」、用户名 `testuser`、密码 `testpass`。默认插件 `ENABLE,CONDSTORE,QRESYNC,IDLE,MOVE`（**不含 UIDPLUS**，用来走 `pending_move`）；要验证 COPYUID 路径用 `IMAPKIT_PLUGINS=ENABLE,CONDSTORE,QRESYNC,IDLE,MOVE,UIDPLUS npm run imapkit`。数据只在内存里，重启即清空。

建议手测顺序：① 收件箱出现种子邮件、面板显示 `QRESYNC`；② `ctl add/flag/expunge` 后列表与已读数跟着变；③ `reset-uid` 后看面板「UID 重建」，已读与附件缓存不丢；④ 在界面移动一封邮件，账户行出现「待认领移动」，对账后归零；⑤ `kill all` 后自动重连并补齐。

**边界**：imapkit 是严格 RFC 服务器，不是 provider 模拟器。QQ 幽灵 UID、iCloud 假 QRESYNC、163 限流这类怪癖仍需真实账户；删除守卫的「服务器返回空列表」也靠单测与真实事故复现，不用 imapkit 手测。

### 4.1.1 首次同步进度快速验证（dev，见 `docs/first-sync-progress.md`）

- **开发模式「模拟首次同步进度」**：同步状态页顶部「DEV · 首次同步工具」→「开启模拟预览」，可切换阶段（连接/发现/收件箱/其他文件夹/补全历史/完成/失败）、暂停/错误态，并直接改文件夹计数、回溯计数、文件夹头部 `fetched/total`、正文 `done/total` 与缺正文数；只覆盖渲染层展示，不请求主进程、不动数据库，5 秒内可看全部布局（列表顶部卡片同源）。「关闭模拟」恢复真实数据。
- **开发模式「重置首次同步」**：同一面板 →「重置首次同步…」→ 二次确认。保留账户、凭据、文件夹勾选与归档规则；清空该账户本机邮件、附件缓存、`first_sync`、文件夹同步游标/对账快照、`sync_pass`、`pending_flag`/`pending_move`、待预取队列并重启引擎，重新走真实首次同步流程（不需要删除并重新添加账户）。主进程 handler 注册、preload 方法与渲染层入口均由 `import.meta.env.DEV` 构建期门控，生产构建整段摇掉（不注册 `dev:reset-first-sync`、不暴露 `devResetFirstSync`、不包含重置与模拟代码）。
- **imapkit 大邮箱场景**：

```bash
npm run imapkit
node scripts/imapkit-ctl.mjs seed INBOX 300          # 默认主题前缀「种子邮件」，可传第三个参数
node scripts/imapkit-ctl.mjs seed Sent 100
# 在 MailDesk 添加本地账户（127.0.0.1:1143、不加密、testuser / testpass），配合「重置首次同步」反复验证
```

- 单测：`src/main/db/dev-reset.test.ts` 覆盖保留账户/文件夹勾选/归档规则与清空邮件/游标/队列/重置 `first_sync`。

### 4.1.2 附件管理页分页快速验证（dev）

- 附件管理页工具条下方「DEV · 附件分页模拟」→「开启模拟」：默认模拟 237 条附件（预设 200 / 237 / 300，可输入 1–5000），只替换渲染层分页查询，不请求主进程、不改数据库；表格、底栏计数、上一页 / 下一页、翻页回顶与选择清空全部走真实逻辑。「关闭模拟」恢复真实附件。
- 模拟数据全部为未下载、不属于真实文件夹；下载 / 打开 / 删除等行操作仍发真实 IPC，对模拟行返回不存在。筛选 / 搜索 / 排序在模拟数据集上本地生效。
- 单测：`src/renderer/src/lib/dev-attachments.test.ts` 覆盖总数钳制、237 条切片与跨页稳定、筛选/搜索语义、三种排序与方向。

### 4.2 真实 Provider 实测记录

#### Gmail（2026-12-16，账号 `tiamo.huawenda@gmail.com`，`imap.gmail.com:993` TLS，应用专用密码）

- **能力**：真实连接实际走 **CONDSTORE，不是 QRESYNC**。debug 日志没有出现 `qresync` 路径，增量轮 `sync_pass.mode = condstore`；因此 Gmail 不能用来验证 QRESYNC 的 `VANISHED` 路径（仍需 iCloud / Dovecot 等支持 QRESYNC 的服务器）。
- **首次同步**：13:34:14–13:34:21 完成 9 个启用文件夹的 bootstrap-full，无错误；首屏收件箱 195 封，随后回溯到 252 封，总本地行 607，缺正文 0，`uid < 1` 的合成行 0。
- **文件夹映射（展示名 / 角色）**：`INBOX`（收件箱）、`[Gmail]/已发邮件`（sent）、`[Gmail]/草稿`（drafts）、`[Gmail]/垃圾邮件`（junk）、`[Gmail]/已删除邮件`（trash）、`[Gmail]/已加星标`、`[Gmail]/所有邮件`、`[Gmail]/重要`、`Notes` 普通文件夹；`[Gmail]` 容器 `\Noselect` 自动禁用。9 个启用文件夹的本地封数与未读数都和 `server_snapshot` 一致（INBOX 252/171，All Mail 281/171，重要 38/17，垃圾邮件 6/6，已删除 3/3，已发送 27/0）。
- **增量**：空闲轮 `mode = noop`（baseline 与 serverModseq 同为 `390939` 时 0 次取头）；服务器 modseq 推进时走 `delta-condstore`（`added 0 / fetched 0`，持续约 0.35–0.8s，未发 `FETCH 1:*`）。空文件夹（草稿 / 已加星标 / Notes）没有游标，每次仍记 `bootstrap full`，无网络额外代价（仅 SELECT/STATUS），符合当前 plan 语义。
- **重复行**：`INBOX` 与 `[Gmail]/所有邮件`、`[Gmail]/重要` 同时启用时，同一 `message_id` 会按文件夹各存一行——607 行里只有 290 个不同 `message_id`（252 封 INBOX 全部也出现在所有邮件，38 封重要与 INBOX 重叠）。这是文件夹模型的预期结果（不按标签合并），但「全部附件」/搜索里同一封邮件会按文件夹出现多次；如果用户只要收件箱，建议在「选择文件夹」里关掉 `所有邮件 / 重要 / 已加星标`。
- **稳定性观察**：13:40 后本机直连 `imap.gmail.com:993` 的 TCP/TLS 握手开始超时（本地 Clash 代理 `127.0.0.1:7897` 探测 204 正常），客户端日志相继出现 `read ECONNRESET` 与 `bootstrap failed`（错误 message 为空字符串）；属于网络环境问题，不是协议结果。建议国内网络通过 Clash TUN / 允许直连 993 再复测断线重连。
- **未覆盖**：网页端删除 / 移动 / 改已读后的服务端→本地对齐；客户端已读 / 移动 / 删除回写；长时浸泡。需要在可直连 Gmail 的网络下继续。

## 5. 新增一个测试

1. 判断目标是不是纯函数；混了 electron / DOM 布局就先拆；
2. 在目标文件同目录建 `*.test.ts`（node 侧）或 `lib/*.test.ts`（渲染侧纯逻辑）；
3. 至少覆盖一条**真实出过的问题**（边界、转义、顺序、空值），再补正常路径；
4. `npm test` + `npm run typecheck` 都过再提交。

## 6. 变更记录

| 日期 | 变更 |
| --- | --- |
| 2026-11-27 | 建立文档：8 个文件 / 55 例的覆盖清单、纯模块与临时库规则、手测边界。 |
| 2026-11-30 | 新增 `src/main/db/attachments.test.ts`（附件管理查询 / 状态 / 分页），总数 9 个文件 / 61 例。 |
| 2026-12-01 | `parse.test.ts` 增加 `buildInlineImages` 的 4 例（缺 part、单图/整封超限、空文件、只处理指定 cid），总数 9 个文件 / 65 例。 |
| 2026-12-01 | 新增 `attachment-tail.test.ts`（收尾判定的安全边界），总数 10 个文件 / 67 例。 |
| 2026-12-01 | 手测清单补「新邮件自动预取」：首次同步不触发、增量/对账触发、关闭开关后不下载。 |
| 2026-12-01 | 新增 `attachment-status.test.ts`（三处入口共用的状态优先级），总数 11 个文件 / 70 例。 |
| 2026-12-13 | 新增 `sync-state.test.ts`（同步事实持久化：pending_flag、server_snapshot、epoch、sync_pass 保留策略），总数 16 个文件 / 106 例。 |
| 2026-12-13 | 新增 `plan.test.ts`（纯决策：QRESYNC/CONDSTORE/full 回退、noop、modseq 精度），总数 17 个文件 / 117 例。 |
| 2026-12-13 | `sync-state.test.ts` 补按 UID 的 flags 对齐与 VANISHED 删除（未知 UID、归档行保护），总数 17 个文件 / 119 例。 |
| 2026-12-13 | 新增 `schema-ahead.test.ts`（共库导致 `user_version` 领先时补 v18 结构），总数 18 个文件 / 121 例。 |
| 2026-12-13 | 新增 `hotkeys.test.ts`（归一化与忽略规则：已消费/组词/长按/浮层），总数 19 个文件 / 126 例。 |
| 2026-12-13 | `hotkeys.test.ts` 补 `layerShouldBlock`（菜单打开时只放行 Ctrl+K/R/,；模态层全部拦下），总数 19 个文件 / 128 例。 |
| 2026-12-13 | 新增 `carry.test.ts`（UIDVALIDITY 重建认领）与 `guards.test.ts`（删除守卫），总数 21 个文件 / 136 例。 |
| 2026-12-13 | 新增 `pending.test.ts`（无 UIDPLUS 移动的 pending 记录），总数 22 个文件 / 139 例。 |
| 2026-12-13 | 新增 `resume.test.ts`（断流 / 事务回滚 / 跨重启的同步落库契约），总数 23 个文件 / 144 例。 |
| 2026-12-13 | `sync-state.test.ts` 补面板摘要（`folderSyncStates`、`recentSyncPassSummaries`），`pending.test.ts` 补按账户统计，总数 23 个文件 / 148 例。 |
| 2026-12-13 | `plan.test.ts` 补 `toStoredMode`（重建记 reset），`sync-state.test.ts` 补守卫错误清理、悬挂 pass 中断、非 noop 优先，总数 23 个文件 / 153 例。 |
| 2026-12-13 | 引入 `imapkit` 协议回放：新增 `imapkit.test.ts`（5 例）与 `scripts/imapkit-server.mjs` / `imapkit-ctl.mjs` 手动环境，总数 24 个文件 / 158 例。 |
| 2026-12-13 | `pending.test.ts` 补目标箱认领（插入前认领、重复行合并、`settlePendingMoves`），总数 24 个文件 / 161 例。 |
| 2026-12-14 | 新增 `sync-log.test.ts`（事件时间线合并与账户归属），总数 25 个文件 / 167 例。 |
| 2026-12-14 | 新增 `first-connect.test.ts`（v21 sync_days、发现清单落库与勾选），总数 26 个文件 / 170 例。 |
| 2026-12-14 | `first-connect.test.ts` 补 `first_sync`（初始化、阶段推进、封数累计、ready 与级联），总数 26 个文件 / 174 例。 |
| 2026-12-14 | 新增 `account-remove.test.ts`（删除账户的级联、残留清理、本地账户保护），总数 27 个文件 / 177 例。 |
| 2026-12-14 | `first-connect.test.ts` 补暂停/恢复（v23 `paused`），总数 27 个文件 / 178 例。 |
| 2026-12-14 | `archive.test.ts` 补未启用文件夹不进入归档候选，总数 27 个文件 / 179 例。 |
| 2026-12-14 | `sync-state.test.ts` 补按文件夹清空待推送已读（批量删除收尾），总数 27 个文件 / 180 例。 |
| 2026-12-14 | `folder-usage.test.ts` 补 `body_bytes`（写正文维护、旧行回填后统计改用实际字节），总数 27 个文件 / 182 例。 |
| 2026-12-16 | 新增 `attachment-selection.test.ts`（5 例），总数 28 个文件 / 194 例；补 §4.2 Gmail 真实 provider 实测记录（CONDSTORE 增量、文件夹映射、跨文件夹重复行、网络限制）。 |
| 2026-12-16 | 架构整改第 2 期：新增 `attachments-fs.test.ts`（5 例）、`download-tracker.test.ts`（10 例）、`attachment-batch.test.ts`（9 例），总数 31 个文件 / 218 例。 |
| 2026-12-16 | 架构整改第 3 期：新增 `invalidation.test.ts`（5 例），总数 32 个文件 / 223 例。 |
| 2026-12-16 | 架构整改第 4 期：新增 `work-tracker.test.ts`（5 例），总数 33 个文件 / 228 例。 |
| 2026-12-16 | 架构整改第 5 期：新增 `statement-cache.test.ts`（2 例），总数 34 个文件 / 230 例。 |
| 2026-12-16 | 补充 imapkit 无界面 selftest 用法与 `MAILDESK_TEST_SECURITY` / `MAILDESK_TEST_USERNAME` 覆盖说明。 |
| 2026-12-19 | 首次同步进度可视化改版与开发期快速验证（重置首次同步 / 模拟进度预览 / imapkit `seed`）实施完成；新增 `dev-reset.test.ts`，总数 35 文件 / 236 例。 |
