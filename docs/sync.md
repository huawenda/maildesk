# MailDesk 同步链路说明书

> **维护约定**：这份文档描述 `src/main/sync/` 的真实行为，不是设想。任何改变同步行为、游标、事件、
> 定时器、错误恢复或数据写入的提交，都必须在同一提交里更新对应小节，并在文末「变更记录」追加一条。
> 只改实现不改文档，视为未完成。
>
> 最后同步：2026-12-19

内容分工：产品规格看 `docs/PRD.md`；项目通用规则看 `AGENTS.md`；本文只讲同步链路怎么跑。

---

## 1. 边界与硬约束

- 只走 IMAP 收信，**不碰 SMTP**（加账户、测试连接、同步全程不允许连 25/465/587）。
- 连上账户就无条件把邮箱里的邮件（含正文）下载到本地，不做「最近 N 封」策略截断；
  首屏窗口只是第一批，其余由历史回溯补齐。
- 本地 SQLite（`node:sqlite`）是唯一数据源，界面只读本地库；点开邮件不再请求服务器。
- Windows 单平台；密码走 safeStorage（DPAPI）异步 API。
- 一个账户 = 一个 `SyncEngine` = 一条 IMAP 连接 = 一条串行队列；账户之间并行。

## 2. 代码地图

| 文件 | 职责 |
| --- | --- |
| `src/main/sync/engine.ts` | 同步引擎门面：状态切换、串行队列调度、各控制器装配与对外薄转发；领域逻辑见下列模块 |
| `src/main/sync/connection-host.ts` | 主连接与正文 worker 连接：连接建立、健康检查、worker 保活、断开回收 |
| `src/main/sync/sync-pass.ts` | 单文件夹同步轮次：SELECT → planPass → FETCH → 落库 → 正文内联/后台接力（含断流重试） |
| `src/main/sync/prefetch.ts` | 新邮件自动预取控制器：持久化队列、正文落库触发、失败退避、超限跳过、批量暂停/恢复 |
| `src/main/sync/backfill.ts` | 历史回溯与后台维护：旧数据修补、缺正文补齐、按批往前翻历史头部与同步范围边界 |
| `src/main/sync/first-sync-flow.ts` | 首次同步状态机：connecting → discovering → inbox → folders → backfill → ready，按持久化阶段续跑与暂停/恢复 |
| `src/main/sync/reconcile-account.ts` | 账户级对账编排：文件夹树刷新时机、浅/深对账判定、`pending_move` 合并与快照落库 |
| `src/main/sync/pending-flags.ts` | 待推送已读/未读标志：推送服务器（按文件夹分组 STORE）与按 UID 清理 |
| `src/main/sync/server-events.ts` | 服务器侧事件（VANISHED/FLAGS）落库与 200ms 合并上报 |
| `src/main/sync/lifecycle.ts` | 后台定时器（轮询 / 对账 / 归档）与断线退避重连调度、兜底轮询循环 |
| `src/main/sync/condstore.ts` | 连接增量能力判定与 CONDSTORE CHANGEDSINCE 标志补丁 |
| `src/main/sync/body-fetch.ts` | 点开邮件时按需补正文 / 内嵌图 |
| `src/main/sync/snapshot.ts` | 「同步状态」面板只读快照构建 |
| `src/main/sync/message-facade.ts` | 消息操作实现：已读推送登记、移动、整箱已读、本地变更计数刷新与进入 IDLE |
| `src/main/sync/archive-control.ts` | 自动存档控制器：手动/定时互斥、安全点停止与归档轮次触发 |
| `src/main/sync/empty-control.ts` | 清空文件夹控制器：同文件夹复用任务、安全点停止与清空轮次上下文装配 |
| `src/main/sync/message-ops.ts` | 删除服务器副本、移动/复制（本地↔服务器）、删除（垃圾箱/永久），由引擎注入连接与调度上下文 |
| `src/main/sync/archive-pass.ts` | 归档轮次执行（规则、sync_pass、进度与事件） |
| `src/main/sync/empty-pass.ts` | 清空文件夹执行（服务器分批删除、复查、本地分批删行） |
| `src/main/sync/work-tracker.ts` | 在途工作追踪（queue/archive/empty/backfill 等分组）与带超时的 drain |
| `src/main/sync/attachment-download.ts` | 附件下载器：缓存优先、流式落盘、去重、取消、预取（`AttachmentDownloader`） |
| `src/main/sync/attachment-tail.ts` | 附件流「数据已收完但流不结束」的收尾判定（纯函数，可单测） |
| `src/main/sync/bodies.ts` | 正文链：缺正文补齐、分块并发下载、内嵌图嵌入（`BodySync`，进度由 engine 快照读取） |
| `src/main/sync/body-chunks.ts` | 正文 FETCH 分块（按封数与估算字节预算切块，纯函数） |
| `src/main/sync/reconcile.ts` | 双向对账：枚举 UID/FLAGS、Message-ID 认领移动、补拉/删除/已读回写、游标与计数 |
| `src/main/sync/maintenance.ts` | 一次性历史修补：附件标记（BODYSTRUCTURE 重算）、收件人姓名（重读 To/Cc 原始头） |
| `src/main/sync/folder-refresh.ts` | 文件夹清单 / 收件箱 STATUS 刷新（含服务器删除文件夹的本地清理） |
| `src/main/sync/manager.ts` | 兼容门面 + 组合根：注入窗口广播与下载任务表，re-export 下列模块的导出 |
| `src/main/sync/events.ts` | 同步事件订阅与分发（窗口广播由组合根注入） |
| `src/main/sync/engine-registry.ts` | 引擎注册表、启停/重连、首次同步暂停恢复、预取开关、同步状态聚合 |
| `src/main/sync/attachment-service.ts` | 附件下载/任务查询/取消/分页查询与缓存标记对账 |
| `src/main/sync/operations.ts` | 消息与文件夹操作编排、跨账户移动/复制/删除、归档规则、正文懒加载 |
| `src/main/sync/download-tracker.ts` | 下载任务表与进度节流广播（纯类，可单测） |
| `src/main/sync/broadcast.ts` | 主进程 → 渲染层广播的薄适配层（只在这里碰 Electron 窗口与通道名） |
| `src/main/sync/parse.ts` | BODYSTRUCTURE 解析、正文/内嵌图/附件收集、MIME 解码与尺寸折算 |
| `src/main/sync/connection.ts` | `buildImapOptions`：测试连接与真实同步共用的连接参数 |
| `src/main/net/probe.ts` | 「测试连接」= verifyOnly 真实登录，不选箱、不拉信 |
| `src/main/db/folders.ts` | 文件夹清单、游标、回溯游标、可见性 |
| `src/main/db/messages.ts` | 邮件行 upsert/移动/删除/归档、UID 索引、未读与占用统计 |
| `src/main/db/message-body.ts` | 正文写入与附件元数据重建、正文缺口/摘要查询、`body_bytes` 维护 |
| `src/main/db/message-rows.ts` | 消息/附件行类型与摘要映射（`SUMMARY_COLUMNS` / `toSummary` / `toAttachment`） |
| `src/main/db/search.ts` | FTS5 / LIKE 搜索与计数 |
| `src/main/db/schema.ts` | 迁移（只追加）；`setting` 表存所有设置与一次性 marker |
| `src/main/ipc/index.ts` | `sync:*`、`accounts:*`、`folders:*`、`messages:*`、`attachments:*` 入口 |
| `src/shared/types.ts` | `SyncEvent` / `SyncStatus` / `MailApi` 契约 |
| `src/renderer/src/App.tsx` | 订阅 `sync:event`，决定何时重拉列表/计数 |

## 3. 核心模型

```
Manager (单例)
 └─ engines: Map<accountId, SyncEngine>
     ├─ queue: Promise        所有 IMAP 任务串行（schedule）
     ├─ client: ImapFlow      一条连接；IDLE、轮询、对账、下载共用
     ├─ pendingFlags          本地已读/未读待推送
     ├─ folderStatus          本轮 LIST 的 STATUS 快照（messages:unseen:uidNext）
     ├─ lastReconcileStatus   上轮真正扫描过的快照
     └─ timers                60s 轮询 / 3min 对账 / 重连
```

### 串行 vs 并行（最容易读错的地方）

- **队列内严格串行**：`schedule()` 把任务串成 Promise 链。bootstrap、手动同步、IDLE 触发的增量、
  60s 轮询、3min 对账、已读推送、移动/删除、点开补正文，全部排同一条链；**附件下载走独立连接，不进 `schedule()`**（见 §7.1）。
- **后台维护链不在队列里**：`startBackfill()` 起的那条链（历史修正 → 正文补齐 → 历史回溯）
  故意不排队，靠 `getMailboxLock` 与队列里的任务互斥。用户点同步能插进历史批次之间。
- **账户之间真并行**：每个引擎独立连接；多账户同时 bootstrap 互不阻塞。
- **同一连接上不会有两个 mailbox lock 同时开**（imapflow 按路径互斥）。

## 4. 生命周期

### 4.1 启动

`app.whenReady` → `openDb` → `registerIpc` → `createWindow` → `createTray` → `startSync()`。
`startSync` 对每个已配置账户 `void engine.start().catch(...)`，不等任何一个账户连上。

### 4.2 添加账户

`accounts:create` → `createAccount()`（INSERT account 行 → `await savePassword()`）→
`startAccountSync(id)`（fire-and-forget，**不 await**）→ IPC 立刻返回账户对象。
弹窗关闭后同步在后台进行，界面靠 `sync:event` 显示进度。
渲染层拿到新账户对象后**立刻切到该账户**（`AccountDialog.onChanged` 带回 `createdId`），
否则会停在旧账户上，看不到新账户的首轮同步（2026-12-14）。

添加账户向导先走 `accounts:discover`（真实登录 + LIST/STATUS，不 SELECT、不拉邮件、不落库），
结果按连接参数在内存缓存 10 分钟；`accounts:create` 收到 `enabledPaths` / `syncDays` 时，
把缓存的文件夹清单用 `seedDiscoveredFolders()` 写进 `folder` 表：侧栏在首次连接前就建树，
用户勾掉的文件夹不会被随后的 `refreshFolders()` 重新打开（`upsertFolder` 不覆盖 `enabled`）。
没有先发现（旧调用方/测试）时退回原逻辑：首次刷新按「系统文件夹默认启用」建树。

**删除账户**（`accounts:remove`）：`stopAccountSyncAndWait()` 先把引擎移出表并
`stopAndDrain()`（等当前同步队列与后台回溯收尾，最多 5s），再删库；删除失败会把同步恢复回来，
避免出现「账户还在但引擎已没了」的僵尸状态。删除完成后强制刷新托盘未读数（之后不会再有
该账户的 sync 事件）。渲染层负责关掉该账户的邮件页签、清搜索与列表缓存。

`accounts:update` 只有连接参数（email/host/port/security/username/password）变化才
`stopAccountSync` + `startAccountSync`；只改显示名不重连。

加密方式共五种（`src/main/sync/connection.ts` 的 `buildImapOptions`，测试连接与同步共用）：

| `security` | 传输 | `doSTARTTLS` | 证书校验 |
| --- | --- | --- | --- |
| `tls` | 993 直连 TLS | — | 校验 |
| `starttls` | 143 明文握手后升级 | `true`（服务器不提供就失败） | 校验 |
| `tls-insecure` | 993 直连 TLS | — | 跳过 |
| `starttls-insecure` | 143 明文握手后升级 | `true`（服务器不提供就失败） | 跳过 |
| `none` | 按端口直连 | 不传，imapflow 机会式升级 | 跳过 |

`none` 是唯一允许退回明文的模式：服务器广告 STARTTLS 就静默升级（测试连接会提示
「服务器自动升级为 TLS」），不广告就明文登录；需要防降级或校验证书时改用显式项。

首屏封数（`setting.pageSize`，默认 200）只决定收件箱第一次拉多少封：设置 → 同步可在
100 / 200 / 500 / 1000 之间切换，其余启用文件夹固定 200 封；更早的历史一律由回溯补齐。

### 4.3 手动同步

`sync:now` / 托盘「立即同步」/ `folders:set-enabled` 之后都会调 `syncNow`：
引擎未连接则 `start()`（走 bootstrap），否则走 `syncNow()`。

## 5. 首轮 bootstrap（`engine.bootstrap`）

入口先看 `first_sync`（迁移 v22）：账户创建时写一行 `connecting`，未 ready 时走
`firstSyncFlow()`（见 5.1）；没有记录（旧账户）或已 ready 走下面的普通流程。

全部串行、`await`：

1. `ensureConnected()`
   - 已连接直接返回；`stopped` 直接返回；**并发调用共用同一次 connect**（`connectPromise`），
     附件重试 / 重连定时器 / 同步队列同时发现断线时不会开出多条主连接。
   - `openPassword()` 解密；失败 → `auth` 错误，本轮结束。
   - `new ImapFlow(buildImapOptions(...))`，挂 `error` / `close` / `exists` 监听，`client.connect()`。
   - 连接参数：30s 连接/问候超时、120s socket 超时、`autoIdleDelay: 5s`。
2. `reconcileAccount("bootstrap")`
   - **必须先对账再增量**：网页版移动过的邮件靠对账按 `Message-ID` 认领本地旧行，
     顺序反了会变成「插一行新邮件 + 删掉旧行」，正文缓存和已读态都会丢。
   - 新账户所有文件夹 `uidValidity === null`，本轮只建文件夹树后返回。
3. `syncAll()`：按 `listFolders()` 顺序（收件箱 `sort_order = 0` 在最前）逐箱 `syncFolder`。
   - 收件箱首屏窗口 = `settings.pageSize`（默认 200，夹在 20~1000）。
   - 其他启用文件夹 = 200 封（`SECONDARY_LIMIT`）。
   - 单个文件夹失败只记日志，继续下一个（`syncAll` 内 try/catch）。
4. `openInboxForIdle()`：`mailboxOpen(INBOX)`，imapflow 5 秒空闲后自动进 IDLE。
5. `lastSyncAt = Date.now()` → `setState("idling")`。
6. `startPolling()`（60s）、`startReconcileTimer()`（3min）、`startHealthWatch()`（30s）只注册定时器，不立即执行。
7. `finally`：`startBackfill()` 启动后台维护链（见第 8 节）。

### 5.1 首次同步（`firstSyncFlow`，`first_sync`）

阶段持久化：`connecting → discovering → inbox → folders → backfill → ready`。

1. `connecting`：`ensureConnected()`，成功后进入 `discovering`。
2. `discovering`：`refreshFolders()`（会发 `folders` 事件，侧栏立刻建树），并用本次
   STATUS 给每个文件夹 `saveFolderServerSnapshot()` 种入对账基线，`reconcileRounds = 1`。
   这修掉了「首轮同步后 3 分钟又全量枚举一遍」的浪费。
3. `inbox`：**只同步收件箱首屏**（`syncLimit`），内联下载正文；完成后阶段推进。
4. `folders`：其余启用文件夹按侧栏顺序逐箱，**只取头部，正文 seed 给后台正文链**
   （`firstSyncActive` 期间只有收件箱内联正文）。续跑时跳过已经有 `uidValidity` 的箱子。
5. `backfill`：先正常收尾（IDLE、`idling`、定时器），再**后台**启动回溯；回溯跑完
   （到底或到 `sync_days` 边界）才写 `ready` + `completed_at` 并 `first-sync {done:true}`。
   不 await 回溯，避免大邮箱把「立即同步」和已读推送堵在队列后面。
6. 任何阶段失败：保留当前 `phase` 与已完成的箱子，`error` 记原因；重连/重启后从该阶段续跑。
   `ready` 之后 `start()` 走普通 bootstrap，`first_sync` 只留作历史。
7. **暂停/恢复**（迁移 v23 `first_sync.paused`）：`sync:pause-first` 写 `paused=1`、发事件后
   `stopAndDrain()`（当前批次收尾）；暂停期间 `bootstrap()` 只把状态置为 disconnected，不连接、
   `finally` 也不启动回溯。`sync:resume-first` 清 `paused`、丢掉旧引擎后重新 `start()`，
   从同一 `phase` 继续（游标与已落库数据都保留）。完成的 `first-sync` 事件带 `durationMs`，
   渲染层据此弹总结 Toast。

- `foldersTotal` = 本次启用的文件夹数；`foldersDone` = 已建立游标（`uidValidity != null`）
  的启用文件夹数，续跑时按库重算，不会重复累计。
- `messagesFetched` 累计首轮头部落库封数（`addFirstSyncMessages` 跨进程累加）。

失败处理：外层 try/catch → `recover("bootstrap", error)`：
- 连接**可用** → 状态置 `error`，保留连接并启动轮询/对账/健康检查，下一轮自愈；
- 连接**不可用**（含半开 socket）→ `dropDeadConnection()` 置空并 `scheduleReconnect()` 指数退避
  （2s、4s、8s…最多 60s，不限重试次数）；`failures >= 3` 才把状态标成「连接中断，正在重试」。

## 6. 常规增量（`syncFolder`）

对每个文件夹：

1. `getMailboxLock(path)` → SELECT。
2. 读 `mailbox.uidValidity` / `uidNext`（`Number()` 转换，bigint 不能直接绑 SQLite）。
   - 任一为 `NaN`（`\Noselect` 容器或异常 SELECT）→ 直接跳过，绝不把无效值写进游标。
3. **UIDVALIDITY 变化**：`resetFolderAfterUidValidity` 先把非归档邮件的正文/已读/星标与附件元数据复制到 `message_carry` / `attachment_carry`，再清空旧 UID 行；随后按首屏窗口重拉最新一批，剩余历史由回溯循环补满整箱。重建扫描时 `saveIncomingWithCarry` 按 RFC Message-ID 认领 carry，复用旧 `message.id`，正文与附件缓存（路径依赖旧 id）都不重下；认领后删 carry，回溯到底或 30 天后清理未认领的。
4. 计算起点：
   - 增量：`from = lastSyncedUid + 1`；
   - 首次：`from = max(1, highest - limit + 1)`（`highest = uidNext - 1`）。
5. 一次 `FETCH from:*` 取 `ENVELOPE / FLAGS / INTERNALDATE / SIZE / BODYSTRUCTURE / To / Cc`。
   - 每 50 封（`BATCH_SIZE`）`saveIncoming` 落库并推 `progress` 事件；
     这一批 upsert 包在**一个事务**里（`db/index.ts` 的 `transaction()`），要么整批进要么整批丢，
     也省掉逐条提交的 fsync 开销。**每批落库后立刻推进 `lastSyncedUid`**（`updateFolderCursor`）：
     连接在 FETCH 中途断掉时，下一次从这一批之后继续，不再从文件夹开头重拉。
   - `setMessageBody`（正文 + 附件元数据）同样在事务里写：先 `UPDATE message` 再重建 `attachment`，
     中途失败不会留下「正文有了、附件没了」的半截状态。
   - `To/Cc` 必须取原始头：QQ 的 ENVELOPE 只给地址本地部分。
   - 进度分母先用 `min(UID 跨度, mailbox.exists)` 夹一次；UID 有空洞时跨度大于实际封数，
     fetch 结束再补一发 `fetched / fetched`，不会停在 183/200。
   - **服务端封数为 0 的箱子不 fetch、也不发进度**；fetch 结束一封都没取到（全是 UID 空洞）时
     同样不发 `0 / 0`。
6. 写游标与计数（`updateFolderCursor` / `updateFolderCounts`）。
   - **游标先推进再取正文**：正文失败时下一轮 `bodyBackfillLoop` 会按 `idsNeedingBody` 补，不会卡住。
7. 先发 `messages { added }` 让列表出现（主题/发件人/时间立刻可见）。
8. 正文：`bodyItems.length <= INLINE_BODY_LIMIT (150)` 时在同一把 mailbox lock 里 `fetchBodies()`；
   超过就 `kickBodyBackfill()` 交给后台正文链（见第 7 节），**不阻塞「已同步」与下一个文件夹**。
9. 内联取正文后补发 `messages { added: 0, bodiesDone: true }` 让摘要/附件标记刷新。
   `added: 0` 不触发托盘通知，避免重复弹窗。

**断流重试**：`syncFolder` 外面包了一层重试（`syncFolderOnce` 是单次实现）——连接仍可用、
错误属于 timeout/socket/closed 这类瞬时故障时，同一文件夹最多就地重试 3 次（1s、2s、4s 退避），
每次重试前重新读库里的游标，从断点之后继续；连接不可用则直接抛出，交给账户级重连，
`syncAll` / `pollFolders` 也不会拿死连接继续试剩下的文件夹。

### 6.1 决策与 QRESYNC（P2）

每轮 `syncFolderOnce` 的「做什么」由纯函数 `src/main/sync/plan.ts` 的 `planPass()` 决定：

```
facts（持久化） + server（本次 SELECT） + caps（连接能力）
  → reset | bootstrap | delta-qresync | delta-condstore | delta-full | noop
```

- **reset**：`uid_validity` 变了。执行器走 carry 重建（§6.3）：保留正文/已读/星标/附件缓存，再按新 UID 重扫。
- **bootstrap**：`last_synced_uid <= 0`，取首屏窗口。
- **noop**：没有新 UID、`highest_modseq` 也没变，跳过 FETCH（仍更新 uid_next / 快照）。
- **delta-qresync**：有 modseq 基线且服务器启用 QRESYNC。`getMailboxLock(path, { changedSince, uidValidity })`
  让 SELECT 直接带回 VANISHED 与变化标志；imapflow 把它们派发成 `expunge`（`vanished: true`）与 `flags` 事件，
  全局监听器立刻落库。新 UID 仍按 `last_synced_uid + 1 .. uid_next - 1` 拉头。
- **delta-condstore**：只有 CONDSTORE。新头照常拉，旧邮件的标志用
  `fetch("1:*", { uid: true, flags: true }, { changedSince })` 补；删除仍交给对账（CHANGEDSINCE 拿不到消失的 UID）。
- **delta-full**：两者都没有。只拉新头；删除/标志交给对账。不是 `1:*` 全量扫描。

注意：`getMailboxLock` 的 QRESYNC 参数**只在这次真的 SELECT 时生效**；常驻 IDLE 的 INBOX 已经选中，
参数会被忽略，离线期间的删除/已读靠 `openInboxForIdle()` 重连时带基线补，在线期间靠事件。
详见 `docs/pitfalls.md` 的 QRESYNC 条目。

事实推进：`updateFolderCursor` 之后写 `folder.highest_modseq`；任何一步失败都不推进，
下一轮继续用旧 modseq 重试。`sync_pass` 记录 `mode`（`qresync` / `condstore` / `full` / `noop` / `reset`）。

## 7. 正文与内嵌图（`fetchBodies`）

实现集中在 `sync/bodies.ts` 的 `BodySync`（2026-11-27 从 engine 拆出）：engine 的 `fetchBodies` / `bodyBackfillLoop` / `kickBodyBackfill` 只是转发，进度与 `bodies` 事件通过 `BodySyncContext` 注入。

- 只处理 `idsNeedingBody`：`body_text IS NULL` 或（`has_html = 1 AND body_html IS NULL`）。
  **已有正文永不覆盖**，附件行也不会重插（会丢 `local_path`）。
- 按「part 号组合」分组，把结构相同的邮件合并成一次 `FETCH bodyParts`，每批 50。
- 没有文本块（`collectTextParts` 为空）的邮件直接写空正文 + 附件元数据。
- 解码：
  - `text/plain` → `body_text`（≤512KB）；`text/html` → `body_html`（≤24MB，超出按 part 号告警后截断）；
    旧上限 2MB 会让「HTML 里直接内联 base64 图片」的营销邮件截成半封；
  - 都没有时用 HTML 去标签兜出纯文本；
  - `snippet` 从正文生成，随 `setMessageBody` 写入。
- 内嵌图：`collectInlineImages`（`image/*`、带 Content-ID、且 disposition 不是 attachment）在同步时一并取回，
  转 `data:` URL 替换 `cid:` 引用；**单张 ≤10MB（BODYSTRUCTURE 的编码尺寸）、整封合计 ≤16MB（解码后）**。
  跳过时打 `[sync] inline image skipped`，除 messageId/uid/数量外还带 `details`（part、MIME、编码、声明尺寸、
  原因 `too-large` / `missing-part` / `empty` / `total-cap`，最多 5 条）——2026-12-01 之前只记数量，无法判断是哪一种。
  若首轮多 part FETCH 漏了图片，正文链会对漏掉的 part 单独再要一次（`inline image refetch failed` 只记失败）。
  上限判断必须按编码尺寸理解：base64 比原图大 1/3，旧的 2MB 上限等价于原图 1.5MB，
  正好卡掉「整封 2MB 以上的纯图片宣传邮件」，整封渲染成空白（2026-11-26 用户实测）。
  带 filename 或 `Content-Disposition: attachment` 的才是附件；inline 图片不计入附件、不挂回形针。
- 附件只写元数据（文件名/MIME/尺寸/part），**二进制不入库**。
- 尺寸口径：一律取 BODYSTRUCTURE 的 octets，base64 按 76 字符 + CRLF 折算
  `(size − ceil(size/78)×2) × 3/4`。
- **正文下载走后台链 + 多连接并行**（首次同步 / 历史回溯的主力）：
  首发顺序（2026-12-19）：**首次同步的 `inbox` / `folders` 阶段不启动正文链**（`sync-pass` 只在 `!firstSyncActive()` 时 `kickBodyBackfill`，`seedBodies` 仍照常暂存结构）；等 `folders` 阶段结束进入 `backfill`，由 `startBackfill()` 的 `bodyBackfillLoop()` 开始补正文，随后再跑历史回溯。避免正文下载与文件夹头部同步抢带宽 / 争主连接锁，导致文件夹阶段进度卡住；增量同步与历史回溯期间的正文接力不变。
  - 触发：`syncFolder` 一批正文超过 `INLINE_BODY_LIMIT`、`backfillBatch` 每批头部落库后、
    启动时的 `backgroundUpkeep`；`bodyRunning` 保证同一时刻只有一条链。
  - 每轮 `messagesNeedingBody(account, BODY_BATCH=500, bodyPrefetchDays)`，按 `sent_at DESC` 最近优先；
    `bodyPrefetchDays > 0` 时只补最近这些天（设置项默认 `0`＝全部），更早的邮件点开时走懒加载。
  - 一个文件夹的 500 封切成 `BODY_CHUNK`（默认 200，`MAILDESK_BODY_CHUNK` 可覆盖，20–500）的块，
    交给最多 `bodyConcurrency`（设置项，1–6，默认 5）条会话并发；
    主连接算一条，其余由 `ensureWorkerClient()` 懒连（`disableAutoIdle`，不参与 IDLE/推送）。
    服务端拒绝并发会话时 connect 失败 → 只记日志并退回主连接，不影响同步。
    并发数每轮从设置读取，改设置后下一条正文链生效。
  - **worker 保活与速死**（2026-11-29）：正文连接空闲时每 `BODY_KEEPALIVE_MS=60s` 发一次 `NOOP`，
    `socketTimeout` 单独设成 `BODY_SOCKET_TIMEOUT=90s`（公司网关 2~3 分钟回收空闲会话，
    空闲靠 NOOP 保活；40s 对弱网/大正文块太激进，2026-11-30 改回 90s，稳定优先）；
    块失败会把块**对半拆开重排**（最多重试两次），坏连接立刻换成新连接；
    一轮里所有 worker 同时被掐断时，最多换 3 轮连接继续处理剩下的块（`BODY_PASSES`）。
  - **结构复用**（2026-11-29）：`syncFolder` 头部那一轮 FETCH 已经带回 BODYSTRUCTURE，
    交给 `BodySync.seed(folderId, items)` 暂存；正文链按块取结构时优先用掉，省掉每块一次结构往返
    （上限 5000 条兜底，历史回溯批次没有结构、照常 fetch）。
  - **进度按每封落库推进**（2026-12-18）：`BodySync.fetch` 每写完一封正文就调用 `noteBodySaved()`，
    更新 `done` 并节流（150ms）推 `bodies { done, total }`；内联 / 后台 / 按需三条路径的落库都计入。
    以前只在整块（最多 200 封）结束后才加一次，慢链路或大块时「缺正文」统计在降、进度条却停在 0。
    `total` 按「本次会话已落库 `done` + 库里当前仍缺正文数」在启动与每个 `BODY_BATCH` 批次结束时校准，
    首次同步期间新落库的头部会让总量随之上调；结束态同样按真实缺口校准，保证 `done / total` 对得上。
    每个 `BODY_BATCH` 批次结束后仍发一次 `messages { added: 0, bodiesDone: true }` 让摘要刷新。
- 兜底 `fetchBody(messageId)`：点开缺正文的邮件时走同一条 BODYSTRUCTURE + part 路径
  （旧实现只取整封前 2MB 的 MIME 源，内嵌图拿不到）。
  正文已在库里但 HTML 仍残留 `cid:`（当初某张图没取到）时，打开会尝试补一次内嵌图：
  只更新 `body_html`，不重写 attachment 表（否则已下载附件的 `local_path` 会被清空）；
  同一会话内每封只试一次，失败下次打开再试。
- 单批 `FETCH` 的估算字节上限 `BODY_FETCH_BUDGET=32MB`（图片编码尺寸 + 每块正文 64KB），
  内嵌图上限放到 10MB 后 50 封大图邮件一次拉回来会吃几百 MB 内存。

## 7.1 附件（缓存 + 预取 + 流式落盘）

目标是「点保存几乎立刻落盘」（对标 Foxmail）：**打开邮件时附件就已经在本地**。

实现集中在 `src/main/sync/attachment-download.ts` 的 `AttachmentDownloader`（2026-11-27 从 engine 拆出）：
连接与 `stopped` 状态通过回调注入，engine 只保留 `downloadAttachment` / `prefetchMessageAttachments` / `cancelDownload` 三个转发方法。

- 缓存目录：`<userData>/attachments/<messageId>/<attachmentId>/<原文件名>`（`src/main/attachments.ts`）。
  按 mtime 做 LRU，超过 `CACHE_LIMIT`（1GB）从最旧的删；启动时跑一次，下载完成后经 `pruneAttachmentCacheSoon` 防抖 5s 合并跑（并发调用共享同一轮，见 `docs/attachments-audit.md`）。
  **保护集合**用 `protectedMessageIds()`（`archived_at IS NOT NULL OR folder.local = 1`，按 500 分块查询）：归档邮件与本地文件夹里的附件是唯一副本，不参与 LRU 也不计入上限；
  保护查询失败时整轮 prune 放弃（fail-closed）。`.part` 半截文件不参与扫描；`rm` 失败的文件不计入 removed、不扣减总量。
  prune 返回真正删掉的附件 id，调用方清 `cached_at` 并广播 `attachments:state` 的 `removed`。
- 删除随库走：永久删除邮件、删除文件夹、删除账户时，
  先用 `messageIdsInFolder()` / `messageIdsInAccount()` 取 id，再 `dropMessageCaches(ids)`
  把 `<messageId>` 目录整个删掉，不等 LRU 兜底（账户删除走外键级联，必须在 `removeAccount()` 之前取）。
  **UIDVALIDITY 重建不删缓存**：carry 复用旧 `message.id`，附件缓存路径不变。
- 下载：`client.download(uid, part, { chunkSize: 2MB })` 的流直接 `pipeline` 进 `createWriteStream`，
  先写 `.part` 再 `rename`（中断不会留下能被当成缓存的半截文件），进度按已写字节节流 120ms 推给渲染层。
  **`chunkSize` 必须显式给，默认 2MB（`MAILDESK_ATTACHMENT_CHUNK` 可覆盖，256KB–8MB）**：
  imapflow 默认 64KB，一个 50MB 的视频就是 ~800 次往返；而 32MB 这种大窗口会撞上公司网关的
  「单次响应时长」上限——实测 24.5MB 附件每次都在一半（约 90s / 12MB）停住，连接不断但不再吐字节，
  watchdog 判 `stalled` 后整段重下，于是永远卡在同一半。2MB 窗口在 138KB/s 下约 15s，
  远低于阈值；重试时窗口还会对半缩小（最小 256KB），慢链路/未知网关限制也能逐步绕过去。
  失败日志带 `chunkSize / elapsedMs / bytesPerSecond`，下次拿日志就能判断是时长限制还是字节限制。
- **0 字节附件**（2026-12-19）：`attachment.size === 0` 时不向服务器取 `BODY[part]`，直接经
  `writeEmptyFile`（先 `.part` 再改名）原子落空文件并走 `cached` 完成链路；空缓存文件同样通过
  `cachedFile` 的「存在且是普通文件」校验。部分 QQ 企业邮 / Exchange 网关对空 part 返回 NIL 或省略该段，
  imapflow `download()` 会返回 `{}`（无 content），旧逻辑据此直接返回 null 导致手动下载立即标「失败」。
  该捷径在缓存命中判断之后、重试循环之前，仍检查取消与 `messageExists`。
- **「数据已收完但流不结束」兜底**（2026-12-01 公司实测）：个别 Exchange/网关在最后一段数据之后
  不发 FETCH 的结束标记，imapflow 会一直等；此时进度已到 100% 却永远不落盘，60s 后判 `stalled`
  并整段重下。现在下载流外面包一层 `PassThrough`：若已收到字节数 ≥ 附件大小、且 5s 没有新字节，
  主动解绑并 `end()`，按成功收尾（日志 `attachment stream did not end, finalizing complete payload`）。
  只有真正缺数据（字节数不足）才走 stalled 重试。
  60 秒没有任何新字节就判定卡死、销毁流按失败上报（`ATTACHMENT_STALL_MS`）。
  **不再整包 `Buffer`**：内存占用只有一个窗口大小。
- **不在 `schedule()` 队列里**：附件下载走独立连接（复用正文 worker 0，连不上退回主连接；
  但**新邮件自动预取只用 worker**，不回退——它可能在同步任务持锁期间触发，回退主连接会自己等自己的锁），
  不会被正文补齐/历史回溯堵住；`attachmentJobs` 按 attachmentId 去重，
  预取与手动保存共用同一次下载，进度监听器按调用方各自挂。
- **预取只有一个触发点：收到新邮件**（2026-12-01）。`messagesGet`（打开邮件）**不再预取附件**；
  手动保存 / 预览 / 打开附件时才按需下载。
  - 后台增量同步/对账插入新行后，等正文写库、附件元数据可读，再按邮件串行下载
    （引擎侧 `drainAutoPrefetch` 排队，一次收到几十封也不会把会话打满）。
  - 首次同步、UIDVALIDITY 重建窗口、历史回填/正文补齐的邮件**不触发**：只有账户已经同步过
    （`autoPrefetchReady`，构造时按「无未完成 firstSync 且文件夹有游标」判断）且该轮是增量（`lastSyncedUid > 0`）才登记。
    所以首次添加账户/首次打开新文件夹仍保持原来的「只铺首屏、附件点开再下」流程。
  - **首次连接期间全程不预取（2026-12-15 修复 S6）**：`autoPrefetchReady` 在存在未完成 `firstSync` 时保持 false，
    后台回溯阶段也不再提前置 true（`syncNow` 同样不放开）；期间到达的新邮件只登记进 `pendingAutoPrefetch`，
    等 `finishFirstSync()` 把阶段标为 ready 后 `flushPendingAutoPrefetch()` 再串行补预取。
    历史拉取的邮件不在增量/对账新增里，永远不触发预取；按需下载不受限。保证限速邮箱首次拉取优先占用带宽。
  - 受设置控制：`setting.attachmentPrefetch`（默认 `true`）关闭时整段跳过；
    上限 `setting.attachmentPrefetchMaxMb`（1 MB / 10 MB / `0`＝无上限，默认 `0`）
    按**单个附件**判断，超过就跳过，不是按整封邮件体积；服务器单附件最大 40 MB，
    所以「无上限」实际等同 40 MB。手动保存 / 打开 / 预览不受这两项限制。
  - **核心使用场景（2026-12-15）**：用户在别处向公司邮箱发大附件，公司电脑常开 MailDesk（托盘驻留 + 不睡眠）并开启自动下载、上限无上限；IDLE `exists` → `syncFolder` → 正文落库 → 预取入队，邮件到达即开始后台下载，人到公司后保存/打开只是本地拷贝。**后续改动不得让这条链路退化**，验收见 `docs/attachments-audit.md` §1.1。
  - **手动批量优先（2026-12-16）**：附件管理页的批量下载 / 保存由 `src/main/attachment-batch.ts` 的会话级串行执行器驱动（并发 1）。任务开始前对所有账户调 `pauseAutoPrefetch()`，`drainAutoPrefetch` / 定时器不再启动新的预取邮件（正在跑的那封取其附件队列允许收尾）；结束（完成 / 取消 / 异常）后 `resumeAutoPrefetch()` 恢复并立即 drain。已下载、正在手动/自动下载、唯一副本丢失的项在批量层跳过；逐项状态仍广播 `attachments:state / progress`，批量层只额外广播 `attachments:batch` 计数。
  - **持久化与重试（2026-12-15，审计 S1–S4）**：待预取队列按账户存 `setting` 的 `attachmentPrefetch:<accountId>`（`db/attachment-prefetch.ts`），新邮件到达入队、全部附件预取成功后移除；引擎启动加载并在首次同步 ready / bootstrap / 手动同步后 drain 续跑。整封失败（含 `workerOnly` 拿不到连接、下载返回 null）按 30s→60s→…→30min 退避定时重试，连接恢复/手动同步时立即重试全部失败条目；因单个附件超过大小上限而跳过的条目标记 `skipped` 不轮询，`settingsSet` 后经 `notifyPrefetchSettingsChanged()` 清标记立即重试；开关关闭时保留队列、重开后续跑。
  预取与手动下载共用 `download()`，但预取静默：不进下载管理器；进度仍会以
  `source: "prefetch"` 推 `attachments:progress`；两处 UI（正文 chips、附件管理页）都按同一 `source` 与状态渲染（进行中的自动下载在附件页「下载中」筛选里也能看到，完成后从筛选里消失）。
- **缓存标记**：`download()` 命中缓存或 `streamToFile` 成功后写 `attachment.cached_at`；
  `pruneAttachmentCache()` 返回被删附件 id，调用方清标记；列表查询还会用 `cachedFile()` 懒校验。
  状态事件（`attachments:state`）在开始与结束时广播 `prefetching / downloading / cached / error`。
  预取进度也以 `source: "prefetch"` 广播；自动预取在进行中会出现在下载管理器快照与附件页「下载中」筛选里，完成后不保留历史。
- **统一状态（2026-12-01）**：`attachments:state` 在开始/结束时广播
  `prefetching / downloading / cached / error / canceled`，并带 `source`（manual / prefetch）与失败原因；
  删除本地副本与 LRU 清理广播 `removed`（2026-12-15），渲染层据此清掉行的 `cachedAt/localPath` 与进度；
  引擎 `stop()` 会 `cancelAll()` 终止全部附件任务并补发 `canceled`，`cancel()` 在重试退避 sleep 期间同样生效；
  `attachments:progress` 也带 `source`。下载管理器快照（`attachments:downloads`）=
  **只含进行中（自动 + 手动）**；完成 / 失败 / 取消即从内存表移除（2026-12-07 起不再保留手动历史，
  标题栏下载浮层已下线，`attachment.cached_at` 才是「已缓存」的唯一事实源）。
  正文 chips 与附件管理页都只订阅这组事件与 `attachment.cached_at`，不各自维护状态机。
- **断流重试**（2026-11-30）：附件下载整段重试，最多尝试 5 次（首次 + 4 次重试，退避 1s / 2s / 4s / 8s）。
  `socket / timeout / closed / stalled` 这类瞬时错误会重下整段（IMAP part 没有简单的断点续传；
  速度让位于稳定），重试前把进度回到 0 并重新 `ensureConnected` + 取可用 worker 连接；
  取消（用户点 ×）不重试。60s 无新字节的 `ATTACHMENT_STALL_MS` 现在也走重试而不是静默失败。
- 保存/打开/预览：一律先查缓存。命中时保存是 `copyFile`、打开是 `shell.openPath(缓存文件)`、
  预览是 `readFile` → data URL，都不再联网。
- **删服务器副本 / 复制前不复用 DB 的 `cachedAt` 跳过**（2026-12-15）：归档与「移动到本地 / 复制到本地」统一调 `AttachmentDownloader.download()` 校验文件并补下，避免标记还在、文件已丢时删掉唯一一份。
  复制到本地时 `copyAttachmentCache` 失败会删掉新复制的消息行与缓存并计为失败；复制到服务器时只删本地镜像行（APPEND 已成功，交给对账拉回）。
- **`setMessageBody` 重取正文不重置附件身份**：按 `part`（其次文件名）复用旧 `attachment` 行的 id、`local_path`、`cached_at`，附件列表为空时清掉旧行。

## 8. 后台维护链（`startBackfill` → `backgroundUpkeep`）

`backfilling` 标志防止重复启动；`stopped` 时直接返回。链内串行：

1. `repairSnippets()`：本地补「有正文但没摘要」的老数据，最多 200 轮 × 50 条（每批只取 50 封，
   避免老数据首启时 500 封 HTML 正文同时进内存；总量仍是 1 万封上限，2026-12-07）；摘要统一走 `toSnippet()`
   （去标签、去实体、去掉纯文本里夹带的 CSS，见 §19）。
2. `refreshAttachmentFlags()`：一次性修正「内嵌图被算成附件」的历史数据。
   - 候选查询按账户 + 启用文件夹；
   - 每批最多 500 封，按文件夹取 BODYSTRUCTURE 重算；
   - 全部成功且不足 500 才写 marker `attachFlagsV6:<accountId>`。
3. `refreshRecipientNames()`：一次性修正 To/Cc 姓名。
   - **只按本地已落库 UID 分批取原始头**（每批 200），不拉服务器整箱；
   - 全部成功才写 marker `recipientNamesV1:<accountId>`；
   - 有更新时发 `recipients` 事件让列表重拉。
4. `bodyBackfillLoop()`：缺正文补齐，每轮 500 封、最近优先，按第 7 节的多连接并行下载。
   - 计数与候选都按账户；连续一批一封都没处理就退出，避免空转。
5. `backfillLoop()` / `backfillBatch()`：历史回溯（见第 9 节）。每批头部落库后 `kickBodyBackfill()`，
   正文由后台链接力（不再挡在回溯循环里）。

顺序原因：修正与补正文都只服务旧数据，不修也不影响新邮件，所以全部放在 `idling` 之后；
它们不在队列里，长时间运行不会挡住收新信。

## 9. 历史回溯

- 游标存在 `folder.backfill_uid`：
  - `null` = 还没开始；`>= 1` = 下一批的上界；`< 1` = 已翻到底。
- 每批 `BACKFILL_BATCH = 500`，取 `from = max(1, cursor - 499)` 到 `cursor` 的头部；
  本批正文交给后台正文链（`kickBodyBackfill()`），批次里不再串行下载正文；
  **无论有没有命中 UID 空洞，都写 `backfill_uid = from - 1`**。
  不能用 `MIN(uid) - 1` 推游标：服务端 UID 有空洞，空批次会让游标原地不动，同一段无限重试。
- 判断「这箱拉完了没」不能用 `folder.total_count`（那是本地行数），要看 SELECT 后
  `mailbox.exists`（服务端真实封数）。本地 ≥ 服务端直接把游标置 0。
- 选箱顺序：`nextBackfillFolder()` 按 `listFolders` 顺序，收件箱优先；只算 `enabled`。
- 每批推 `backfill { done, total, finished }`；`done` 是本地封数，`total` 取
  `max(serverTotal, done)`。
- 连续两轮没进展（各等 2s）就退出；新邮件让 `totalCount` 变大后，下次 `startBackfill` 会再跑。
- **账户级回溯边界**（`account.sync_days`，迁移 v21）：取值时算 `cutoff = now - days * 24h`；
  一批里出现 `internalDate` 早于 cutoff 的邮件就不再入库，并把 `backfill_uid` 置 0 结束这箱
  （UID 大致按到达时间递增）。只限制回溯，收件箱首屏与增量同步不受影响；改小范围不回删已下载邮件。

## 10. 对账（`reconcileAccount`）

扫描与认领实现在 `sync/reconcile.ts`（2026-11-27 拆出）；engine 只决定「这一轮跑不跑、扫哪些文件夹、什么时候更新 STATUS 快照」。

目标：把服务端的「删除 / 移动 / 已读」对齐到本地，并把文件夹清单也双向同步。

顺序（串行）：

1. `flushFlags()`：先推本地待发的已读态，避免刚推上去的已读把 STATUS 快照弄脏。
2. 文件夹树刷新（`refreshFolders`），**不再每轮都做**：
   - 手动同步、进程首轮、距上次刷新 ≥ 15 分钟（`FOLDER_REFRESH_INTERVAL`）才执行；
   - 其余轮次只对收件箱发一次 `STATUS`（`refreshInboxStatus`），
     让新邮件与手机端读信仍能在 3 分钟内被识别，其余文件夹等整树刷新或深度扫描；
   - 刷新时：`LIST` + `STATUS (MESSAGES UNSEEN UIDNEXT)`，upsert 全部文件夹
     （**不覆盖 `enabled`**），记录 `folderStatus` 快照；
   - `\Noselect` 容器强制 `enabled = 0`（见第 14 节）；
   - 服务端已删除的文件夹：先 `DELETE FROM message WHERE folder_id` 再删 folder
     （SQLite 级联删不触发 FTS 的 AFTER DELETE 触发器，会留残影）。
3. 决定扫描目标（两段式）：
   - 深度扫描：`reconcileRounds % DEEP_RECONCILE_EVERY(5) === 0`。**进程启动不再强制深度扫描**：
     `lastReconcileStatus` 从 v18 起落库（`folder.server_snapshot`），构造引擎时装回内存；
     有持久化快照时 `reconcileRounds` 从 1 开始，首轮走浅对账；只有全新账户（没有任何快照）
     才在首轮深度扫描。手动同步也不强制深度扫描：STATUS 没变化就不拉 `1:*`；
   - 否则只扫 STATUS 快照变化过的文件夹：
     新邮件改 `uidNext`，删除改 `MESSAGES`，手机端读信改 `UNSEEN`；
     拿不到快照时保守扫描。非收件箱的快照只在整树刷新时更新，最晚等一次整树刷新或深度扫描。
   - `\Flagged` 这类不进 STATUS 的变化由深度扫描兜底。
4. 对每个目标文件夹：SELECT → `FETCH 1:* (UID FLAGS)` → `serverIndex`。
   - 服务端封数 > `RECONCILE_MAX_MESSAGES (20000)` 的箱子跳过，只靠增量。
   - UIDVALIDITY 变化跳过，交给 `syncFolder` 的 carry 重建（保留正文/已读/附件缓存，其余靠回溯补齐）。
5. 本地与服务端做差集：
   - 只在服务端（arrival）→ 分块 200 取头部；若 `Message-ID` 命中「本地消失行」，
     直接 `moveMessageRow` 认领（保留正文/附件/已读态），否则插入新行并取正文；
   - 只在本地（vanished）→ **先过删除守卫**（`sync/guards.ts`）：扫描不完整、服务器返回空列表、
     或缺失超过一半（本地 ≥ 20 封）时拒绝删除，写 `folder.last_error = "guard:*"`、发 `guard` 事件；
     通过后才删未被认领的本地行；
6. 已读态：服务端 `\Seen` 覆盖本地；`pendingFlags` 里还没推上去的跳过。
7. 更新游标（`lastSyncedUid = max(local, 服务端最大 UID)`）与计数。
8. 本轮成功扫完的文件夹才更新 `lastReconcileStatus`（中途抛错则下轮重扫）。
9. 有变化时发 `reconcile { added, removed, moved, flags, folders }`：
   `folders` 是删掉的文件夹数量；即使其余计数全为 0，侧栏也要据此重拉清单。

`reconciling` 标志防止重入；整个函数外层 try/catch，失败只记日志，`finally` 复位。

- **去重**：手动同步后 60s 内的定时轮直接跳过——两者都进 `schedule()` 队列时，定时轮会晚 1s
  再扫一遍同样的文件夹（实测日志里出现两行 `reconcile ... flags 2`）。
- **日志**：`[sync] reconcile <邮箱> reason <manual|timer|bootstrap> ... flags N samples [...]`，
  `samples` 是最多 8 条 `文件夹#UID`；同一批 flags 反复出现时，据此判断是手机端改的还是本地推不上去。
- **文件夹级操作**（2026-12-01，侧栏右键）：`markFolderRead` 先在服务端 `STORE 1:* +FLAGS \Seen`
  （序列号，覆盖服务端全部邮件，包括尚未回溯到本地的），再一次性把本地行标已读并刷新计数；
  `emptyFolder`（邮箱管理页的永久删除）用 `messageDelete("1:*")` 永久清空，复查剩余 UID、必要时按 UID 补删，
  确认服务器为空后才清本地库（`dropMessageCaches` + 清行 + 重置回溯游标），失败不动本地；
  侧栏的「清空文件夹」不走它，而是 `trashAllFolder` → 复用 `moveMessages` 把整箱邮件 MOVE 到垃圾箱（可恢复）；
  MailDesk 本地文件夹同样支持（目标账户自己的 `role='trash'` 文件夹，即 `local-trash`），走本地→本地改行，不联网。

## 11. 实时性与定时器

- **IDLE**：`openInboxForIdle` 让 INBOX 保持选中；imapflow `autoIdleDelay: 5s`。
  `exists` 事件（仅收件箱）→ `schedule(syncFolder(inbox, FIRST_SYNC_LIMIT))` → 回到 IDLE。
  重连/首次进入 IDLE 时 `mailboxOpen` 带 QRESYNC 基线，离线期间的删除/已读在 SELECT 阶段补齐。
- **QRESYNC 事件**：连接建立时挂 `expunge` / `flags` 监听（都先确认 `this.client === client`）。
  `expunge.uid` 存在就按 UID 删本地行并清附件缓存；`flags` 更新已读/星标。本地有同一封的待推送项
  且值不同时以本地为准，等 `flushFlags`；值相同就清掉待推送项。事件不逐条 COUNT，
  200ms 内合并成一次计数刷新，并发 `reconcile` 事件让界面重拉列表（`removed` / `flags` 计数）。
- **60s 兜底轮询**：对所有「已启用且同步过」（`uidValidity` 非空）的文件夹各做一次常规增量
  `syncFolder(folder, quiet = true)`，只从各自游标往后取新 UID，不枚举 `1:*`；
  QQ 实测不主动推新邮件，只有再次 SELECT 才回 EXISTS，所以除了 IDLE 还要这层兜底。
  轮询走队列；`quiet = true` 不把状态灯切到「正在同步」；单个文件夹失败只记日志；
  循环结束再 `openInboxForIdle()` 回到 IDLE。没有 QRESYNC 的服务器上，删除 / 移动 / 已读仍由对账兜底。
- **主连接健康检查**（30s）：半开 socket 不会触发 `close`，定时检查 `client.usable`，
  不可用就 `dropDeadConnection()`（置空 + 退避重连）；轮询、对账、同步循环在每次操作前也做同样的检查，
  不会拿死连接反复失败。
- **3min 对账**：见第 10 节；走队列。
- **6h 自动存档检查**：见 §12.1；只在规则启用、账户同步过且连接可用时跑，`stop()` 一并清理。
- **重连**：`close` / `error` → 只清理「属于当前 client 的引用」→ `scheduleReconnect()`；
  `ensureConnected()` 发现 `client.usable === false` 也会先丢弃再重连。
  失败次数映射 2s、4s、8s…最多 60s，**不限次数**；连续 3 次失败状态变 `error: 连接中断，正在重试`。
  重连成功后重新跑 bootstrap（对账 + syncAll），每批已落库的游标让首轮不会从头再来。
- bootstrap 成功进入 `idling` 后注册定时器；`syncNow` 失败收尾与 `recover()` 在 `error` 状态下也会补注册轮询/对账。`stop()` 会清空定时器与连接。

## 12. 本地操作（服务器先行）

- **本地操作期间暂停服务器事件**：`moveMessages` / `deleteMessages` / `emptyFolder` / 归档删除服务器副本 /
  整箱标已读都会在服务器侧触发 EXPUNGE 或 FLAGS。事件处理器如果同时落库，会和「先 MOVE、再按 COPYUID
  改本地 UID」抢顺序（事件先删掉源行，`moveMessageRow` 就找不到行）。这些操作通过
  `withoutServerEvents()` 把 `expunge` / `flags` 处理暂停，结束后由本地逻辑或下一轮对账收尾。
- 已读/未读：`markRead` 把 `folderId:uid → bool` 写进 `pending_flag`（先落库）并同步内存 `pendingFlags`，
  `flushFlags` 用 `STORE \Seen` 推送；成功后删行，失败留在库里，下次对账前重试。
  服务器侧的 `flags` 事件如果给出相同值，会清掉对应待推送项；值不同时以本地待推送为准。
- 移动：`messageMove(..., { uid: true })`；服务器返回 `uidMap` 就原地 `moveMessageRow`。
  没返回（QQ 不支持 UIDPLUS）时：本地行先搬到目标文件夹（`nextLocalUid` 合成负数 UID），
  同时写 `pending_move`（源/目标、RFC Message-ID、旧 UID），正文/附件/已读都保留。
  对账在目标箱看到同一 Message-ID → 回填真实 UID；源箱还能看到 → 搬回源箱（移动实际失败）。
  pending 行不允许二次移动/移动进本地账户，等认领后再操作；永久删除只清本地与 pending 记录。
  - `pending_move` 行在 `folderUidIndex` 里是负数 UID，对账的 vanished 计算会跳过，避免被误删。
  - **认领必须在插入前发生**：常规增量/回溯往往比对账先看到目标箱里的服务器副本，
    `saveIncomingWithCarry` 会先按 RFC Message-ID 认领 `pending_move`（复用原行 id、正文、
    附件缓存与本地已读态），再决定是否插入，避免「负数 pending 行 + 真实 UID 新行」两份。
    若回填前已经有重复行占用该 UID，删掉那行、保留信息更全的 pending 行。
  - **对账兜底**：`settlePendingMoves()` 只看本地库，在 `reconcileAccount` 计算目标文件夹后、
    浅对账可能整轮跳过之前对所有启用文件夹跑一遍，用于修复旧窗口留下的重复行；命中时记
    `[sync] pending move settled` 日志。
- 删除：非永久 → 移到垃圾箱（已在垃圾箱的直接 purge）；永久 → `purgeByFolder`。
  - `purgeByFolder` 先整批 `STORE \Deleted + EXPUNGE`，再 `FETCH` 复查剩余 UID，
    逐封补删，只删确认消失的本地行，其余计入 `failed`
    （QQ 多 UID EXPUNGE 实测会漏删）。
- 本地操作成功后只发 `messages { added: 0 }`：界面已乐观更新，不再整箱重取。

## 12.1 自动存档（本地归档）

> 引擎侧契约（触发/重连补跑、删除服务器副本的返回值与 UIDPLUS 语义、队列与 IDLE 收尾、
> pending_flag 清理、`sync_pass` 诊断）以 [sync-engine-rework.md](sync-engine-rework.md) §10.1 为准；
> 本节描述当前实现细节。

- 规则存 `setting` 表（`archive:<accountId>`），默认关闭；启用后 `startArchiveTimer` 每 6 小时检查一次，
  两次运行至少隔 1 小时，且要求账户已同步过（`autoPrefetchReady`）与连接可用。
- 候选查询完全走本地库（`archiveCandidates`）：`archived_at IS NULL`、`is_read=1`、`is_flagged=0`、
  `sent_at` 早于 N×30 天，**`folder.enabled = 1`**，文件夹范围限定 `role='inbox'`（或再加 `role IS NULL`）；
  系统箱与垃圾箱天然排除，用户隐藏的文件夹不会被归档。
  每轮按 `batchSize`（默认 100）截断，最旧的先处理。
- 逐封执行（`sync/archive.ts`）：确保正文（缺则 `fetchBodyNow`）→ 逐个缓存附件（走 `AttachmentDownloader`，
  缓存优先、2MB 分窗重试）→ 删除服务器副本 → **搬进该账户在 MailDesk 下的专属归档文件夹**
  （`ensureArchiveFolder(account)` 按 `folder.archive_account_id` 查找/创建；`archiveIntoLocalFolder`：
  写 `archived_at` + 改 `folder_id` + 合成负数 UID，一次事务）。任何一步失败就跳过，服务器副本保持不动。
  账户归档文件夹不可重命名但允许删除（界面二次确认；删除后解除映射，下次归档或复原按需重建空文件夹）；删除账户时保留归档文件夹并解除 `archive_account_id` 绑定；同一邮箱重新添加时 `ensureArchiveFolder` 会按邮箱名认领 `/Archive/*` 下无归属的旧归档目录，不新建第二个。
  `deleteServerCopy` 在无 UIDPLUS 时会先 `SEARCH DELETED` 预检：本箱还有目标之外的待删除邮件就跳过这一封（避免普通 `EXPUNGE` 误删网页端/其它客户端挂起的删除）。
  `deleteServerCopy` **必须检查 `imapflow.messageDelete` 的返回值**（失败返回 `false` 不抛错）：返回 false 时
  再用 `fetchOne` 确认服务器上是否真的已不存在，只有确认不存在才算成功，否则抛错让整封失败。
  归档成功后清掉源 `(folderId, uid)` 的内存 `pendingFlags` 与持久化 `pending_flag`。
- 手动与定时共用 `archiving` 互斥：运行中重复调用返回同一个 Promise；定时器跳过。bootstrap / `syncNow` /
  重连成功后会补调一次 `maybeArchiveOnTimer()`，断网或睡眠错过 6h tick 时不必再等一轮。
- 每轮写一条 `sync_pass(kind='archive', folder_id='', mode='full')`，`result` 含 archived/skipped/failed/elapsedMs；
  结束后 `openInboxForIdle()` 切回收件箱（否则 IDLE 会挂在最后处理的自建箱上）。`moveToLocalFolder` 同样收尾。
- 删除成功后该行在服务器上已无 UID：`reconcile` 跳过 `archivedAt !== null` 的 vanished 判定；
  `markRead` 不再推送已读；`moveByFolder` 用合成负数 UID 只改本地 `folder_id`；`deleteMessages` 直接清本地行。
- 附件缓存 LRU（`pruneAttachmentCache`）通过 `protectedMessageIds` 排除归档邮件与本地文件夹（`folder.local = 1`）的附件：它们是唯一副本；查询失败时整轮放弃。
- 每轮结束写回 `lastRunAt` / `lastResult` 并发 `archive` 事件（界面据此重拉列表徽标与角标）。
- 归档进度（2026-12-14）：`runArchive` 每封开始前与整轮结束通过 `onProgress` 回调上报
  `{ done, total, archived, skipped, failed, subject }`；引擎 hooks 经 `sync/broadcast.ts` 的
  `broadcast("archiveProgress", …)`，经 `archive:progress` 只发给窗口（不进同步事件时间线）。
  归档在账户同步队列里串行执行，但每封之间都有 await（正文、附件、IMAP 删除），主进程事件循环
  不会被占住；队列被占用期间该账户的新信同步与对账会等待，界面不受影响。
- 候选查询多取一列 `subject`，仅用于进度文案。
- 后台进度恢复（2026-12-18）：`ArchiveController` 保留 `running` 与最后一帧 `progress`（pass 结束清空），`engine.archiveState()` 经 `archive:state` 查询返回给弹窗；弹窗关闭后重开能直接显示进度并在结束后刷新规则/预览。
- 归档**不导出 `.eml`**：正文在库里、附件在缓存目录，删服务器副本后不再需要联网；换机/清库不可恢复。
- MailDesk 本地账户（迁移 v13；v26 删除固定收件箱 / 已发送）：`account.kind='local'` 的隐藏账户 `maildesk-local` 持有 `folder.local=1` 的
  账户归档文件夹 / 已删除 / 自建文件夹；`listAccounts` 只返回 `kind='imap'`，同步引擎永远拿不到它，
  `refreshFolders` 的「服务器已删文件夹」清理也按账户隔离，不会误删本地文件夹。
- **跨账户移动**（2026-12-02）：`operations.moveMessages`（`manager.moveMessages` 兼容导出）按「来源是否本地 / 目标是否本地」拆四路——
  本地→本地直接 `moveMessageRow`（合成负数 UID）；服务端→本地走 `engine.moveToLocalFolder`（正文 + 全部附件
  先落本地 → 删服务器副本 → 写 `archived_at`，失败整封跳过）；本地→服务端走 `engine.moveToServerFolder`
  （`sync/eml.ts` 用缓存重建 MIME → `APPEND`，成功用返回 UID 改行并清 `archived_at`，无 UID 则交给对账）；
  服务端→服务端沿用原 MOVE。本地账户没有引擎：非永久删除先把本地行移进本地「已删除」（`local-trash`，可复原），
  永久删除、或本来就在「已删除」里的邮件才删库 + 清附件缓存。
- **复制**（2026-12-02）：`messages:copy` 走 `operations.copyMessages`（`manager.copyMessages` 兼容导出），同四路——本地→本地复制行 + 复制附件缓存；
  服务端→本地先缓存正文/附件再 `duplicateMessage`；本地→服务端 APPEND 后用返回 UID 在本地建镜像；
  服务端→服务端 IMAP `COPY`，按 COPYUID 建本地镜像（没有 COPYUID 就交给对账）。源邮件与服务器副本都不动。

## 12.2 批量清空文件夹

- `folders:empty` → `operations.emptyFolder` → `engine.emptyFolder()`，在账户串行队列里执行；`folders:trash-all` 仍是可恢复的“移到已删除”，两者语义不同。
- 服务器删除按 **500 UID 一批**：先 `fetch 1:*` 拿本次要处理的 UID，逐批 `messageDelete` → 复查该批剩余 → 补删 → 再复查。每批结束推一次 `folders:empty-progress`（`phase=server`）。没有 UIDPLUS 时普通 EXPUNGE 会清掉本箱所有 `\Deleted`，这是“整箱清空”本身要的结果。
- 本地删行每 **800 行**一批（每条触发 FTS 触发器），批间 `setImmediate` 让出事件循环，并推 `phase=local` 进度。只有服务器确认消失的 UID 才删本地行；服务器复核失败时不删本地，避免守卫事后把本地锁死。
- 清空成功后清 `pending_flag` 与 UIDVALIDITY carry，游标推到 `uidNext - 1`；部分成功只清对应 UID 的待推送记录，返回 `failed` 并在日志写明剩余。
- 本地账户文件夹走 `folders:empty-local`（主进程分批删行 + 一次 `readdir` 清附件缓存，同样推 `folders:empty-progress`），渲染层不再先取全量 id。
- 安全点停止：`folders:empty-stop` 只结束当前清空轮次（当前一批之后），已删除的行保留，结果 `stopped=true`，不会写成失败；归档对应 `archive:stop`。
- 同一文件夹 `emptyTask` 复用；每轮写 `sync_pass(kind='empty')`，失败/部分成功写 `folder.last_error`，成功清普通错误；同步状态页显示「清空中」。
- 附件下载完成后再核一次消息行是否还在：清空/删除账户期间完成的下载会删掉刚落盘的文件，不再把缓存目录建回来。
- 附件缓存清理沿用 `dropMessageCaches()` 的一次 `readdir` 交集。

## 13. 附件

- 元数据在解析正文时写入 `attachment`（含 part 号）；二进制不入库。
- 预取（打开邮件后静默下载）受 `attachmentPrefetch` / `attachmentPrefetchMaxMb` 两个设置控制，
  关闭或单个附件超过上限就不预取，见 §7.1。
- `attachment.cached_at` 是附件管理页的「已下载」依据：下载成功写入，LRU prune 与列表懒校验清空；
  `local_path`（用户另存路径）不参与 LRU。
- 下载：`downloadAttachment` 有 part 直接 `client.download(uid, part)`；
  老数据没 part 才 `fetchOne` 查 BODYSTRUCTURE 兜底。
- 进度：约 120ms 节流推 `attachments:progress`；DownloadTask 只保留进行中任务（完成 / 失败即移除，2026-12-07）。
- 取消：销毁下载流，按 `canceled` 返回 null。取消标记是**每次下载尝试的局部变量**，不是下载器级的 Set
  （2026-12-08：旧实现取消后标记残留，重试会被 `run()` 入口拦下直接返回 null；且重试时旧流的 catch
  会因标记被清而误发 `error`，界面留下「失败」项）。`cancel()` 同时把该附件的 job 从任务表摘掉，
  旧 job 的 `finally` 只在自己仍是当前任务时才删除，重试会立刻新建任务。
- 保存/打开后 `recordDownloadPath` 记录落盘路径，「打开文件夹」用 `shell.showItemInFolder`。
- 列表「大小」是整封 RFC822 字节，附件 chip 是解码后大小，两者本来不相等。

## 14. 文件夹可见性

- `folder.enabled` 决定侧栏显示与是否参与同步。
- 新发现文件夹：系统角色（inbox/sent/drafts/trash/junk）默认开，自建目录默认关。
- 「选择文件夹」→ `folders:scan`（真实连服务器刷新清单）→ `folders:set-enabled`
  → `setFolderSelection`（收件箱强制启用）→ `syncNow`。
- 所有循环（syncAll / 回溯 / 对账 / 正文补齐 / 托盘未读数）都只处理 `enabled = 1`。
- `\Noselect` 容器（如「其他文件夹」）强制不同步：新发现时不自动启用，刷新时把历史库里
  误开的旧值关掉，`syncFolder` 见到 NaN UID 体系直接跳过。
- 系统文件夹排序：inbox 0 / archive 1 / sent 2 / drafts 3 / junk 4 / trash 5 / 自建 50+。

## 15. 事件与状态契约

`emitSync()` 同时广播给渲染层（`sync:event`）与主进程订阅者（托盘）。

| 事件 | 字段 | 何时发 | 渲染层反应 |
| --- | --- | --- | --- |
| `state` | `status` 完整快照 | 状态变化 | 状态灯/耗时/错误/进度 |
| `progress` | `accountId, folder, fetched, total` | 每 50 封落库 | 「正在下载 收件箱 50 / 200」 |
| `bodies` | `accountId, done, total, finished?` | 正文补齐 | 「正在下载正文 N / M」 |
| `messages` | `folderId, added, bodiesDone?` | 新邮件落库 / 正文写完 | `folderTick`；`added > 0 \|\| bodiesDone` 时 `refreshTick` |
| `reconcile` | `added, removed, moved, flags, folders?` | 对账有差异 | 计数 + 任一字段 > 0 时重拉列表/文件夹/未读 |
| `folders` | `accountId, added, removed` | 文件夹树刷新有增删 | `folderTick`（空邮箱首轮也要立刻建树） |
| `first-sync` | `accountId, phase, foldersTotal, foldersDone, messagesFetched, folder?, done?, error?, paused?, durationMs?` | 首次同步阶段推进 / 暂停 / 完成 | 列表顶部卡片；`done` 时收起并弹总结 |
| `recipients` | `updated` | 姓名修正 | 重拉列表 |
| `backfill` | `accountId, folderId, folder, done, total, finished` | 每批回溯 | 「补全历史 N / M」 |

- `messages.added === 0` 是「本地变更回执」或「正文写完」：前者界面已更新，后者带 `bodiesDone`。
- 托盘只在 `messages.added > 0` 且窗口不在前台时弹 Toast。
- `SyncStatus` 字段：`state/accountId/folder/lastSyncAt/error/startedAt/progress/bodies/firstSync`；
  `firstSync` 只在首次同步未 ready 时有值（来自 `first_sync` 的内存缓存），完成后为 null；
  `folder` 只在 `selecting`/`fetching`/`error` 时表示当前文件夹，`idling` 与 `disconnected` 时清空
  （避免出现「已同步（某个文件夹）」这种误导性状态）；
  多账户时 `engine-registry.syncStatus()`（manager 兼容导出）按 `error > fetching > selecting > connecting > idling > disconnected`
  取一个代表值；**界面按账户投影时必须传 `sync:status` 的 `accountId` 参数**，这时只返回该账户的
  状态（引擎不存在时返回 `disconnected`），避免第二个账户的进度覆盖当前账户（2026-12-14）。

### 15.1 「同步状态」面板契约

- `sync:overview` → `SyncOverview { generatedAt, accounts: AccountSyncSnapshot[], eventLoop: EventLoopStats }`；
  **只读内存 + 本地 SQLite，不发起任何 IMAP 请求**，打开页签不会打断同步。
  同步状态是画布单例页签（不是对话框）：只有页签激活时每 1s 轮询，切走立即停止。
  `eventLoop` 来自 `src/main/metrics/event-loop.ts` 的 `monitorEventLoopDelay`（10ms 分辨率、
  5 分钟滚动窗口），字段为 p50/p95/p99/max（毫秒）与 samples；它只服务 P4 判断（p95 > 50ms
  才考虑 utilityProcess 拆分），不写库、不落盘。
- 每个 `FolderSyncSnapshot`：`localCount/unreadCount`（来自 `folder` 行）、`serverCount`
  （最近一次 STATUS 或 SELECT 的缓存，可能比真实值旧几秒）、`lastSyncedUid/uidNext/backfillUid`、
  `backfill`（正在补这箱时的 done/total）、`busy`（fetching/backfilling）、`lastSyncAt`（会话内）；
  以及持久化事实 `syncMode`（`folder.last_scan_kind`）、`lastScanAt`、`lastError`
  （`guard:*` 时界面显示「已拦截删除」，其它错误显示「同步异常」）、`highestModseq`、`syncEpoch`。
  **UIDVALIDITY 重建必须落成 `syncMode = "reset"`**：执行器在 `planPass` 之前就把 facts 置空，
  规划器只会给出 bootstrap，所以 `toStoredMode(plan, uidValidityReset)` 由执行器传重建标记；
  否则面板会把重建误报成「全量扫描」。
- `AccountSyncSnapshot` 额外包含 `pendingTasks`（`schedule()` 入队计数）、`pendingFlags`、
  `pendingMoves`（按账户统计的 `pending_move`）、`recentPasses`（最近 12 条 `sync_pass` 摘要，
  新的在前，`result` 里的 `added/fetched` 已摊平；未知 `mode` 为 `null`，不回退成 `full`）、
  `nextPollAt/nextReconcileAt/nextRetryAt`、`totals.missingBody`（复用按账户的缺正文统计）。
  `recentPasses` 先取更宽的窗口，**优先保留非 `noop`**，再用 noop 补满：轮询每 60s 一条 noop，
  只按时间取会把 UID 重建/对账记录几分钟内刷掉。
- **守卫错误的生命周期**：对账触发守卫时写 `folder.last_error = "guard:*"`；普通文件夹扫描成功
  只清非 guard 错误（`clearFolderSyncError`），守卫错误保留到下一次健康对账
  （`clearFolderGuardError`）。否则每 60s 的轮询会把「已拦截删除」擦掉，面板基本看不到。
- **中断的 pass**：进程启动（`start()`）时 `abandonIncompletePasses()` 把上一进程没收尾的
  `sync_pass`（`finished_at IS NULL`）标成 `error = "interrupted"`、`finished_at = started_at`，
  避免面板永远显示「进行中」或算出几小时的假耗时。
- `sync:reconnect` = `stopAccountSync + startAccountSync`，只用于 `error`/`disconnected`。
- 事件时间线用的 `accountId` 已补到 `messages/reconcile/recipients/bodies/progress/backfill/folders`。
- 时间线只保留「有信息量」的进度：`fetched === 0` 的 `progress` 直接丢弃；
  同一文件夹的 `progress`、同一账户的 `bodies`、同一文件夹的 `backfill` 连续出现时只更新最后一行，
  不按每 50 封/每批刷屏。**同一账户连续的 `selecting` 状态只保留最新一条**（首轮同步逐个文件夹
  切换会刷出十几条），不同账户之间不合并；同一账户完全相同（状态/文件夹/错误）的 `state` 事件
  也去重。文件夹表里空箱子的回溯显示「无历史」，不显示「未开始」。
- 渲染层 `use-sync-feed` 按 `accountId` 分桶（`AccountSyncFeed`），App 只把当前账户投影给侧栏/
  标题栏/列表空状态；账户切换不重置引擎状态。事件里的账户统一由
  `lib/sync-events.ts` 的 `syncEventAccountId()` 取出（`state` 在 `status.accountId`，其它在顶层）。
- 新增快照字段时必须同步更新本节与 `docs/PRD.md` 4.3；时间线只在渲染层缓存，不落库。

## 16. 数据与游标

| 位置 | 含义 |
| --- | --- |
| `folder.uid_validity` | 上次同步看到的 UID 体系；变化即走 carry 重建（先窗口、后回溯） |
| `message_carry` / `attachment_carry` | UIDVALIDITY 重建的临时正文与附件元数据（v19）；按 RFC Message-ID 认领后删除 |
| `pending_move` | 无 UIDPLUS 的移动临时记录（v20）；目标箱按 Message-ID 认领、源箱回滚后删除 |
| `folder.uid_next` | 上次同步看到的 uidNext |
| `folder.last_synced_uid` | 增量起点（下一封从 +1 开始） |
| `folder.backfill_uid` | 历史回溯游标（`null` 未开始 / `< 1` 到底） |
| `folder.server_snapshot` | 上次**真正扫描成功**的 `messages:unseen:uidNext` 快照（v18）；重启后装回 `lastReconcileStatus`，服务端没变就跳过深度扫描 |
| `folder.highest_modseq` | 上次成功同步的 HIGHESTMODSEQ（v18，TEXT 十进制）。P2 起作为 QRESYNC/CONDSTORE 的 `changedSince`；失败不推进 |
| `folder.sync_epoch` | UIDVALIDITY 重建计数（v18），每次重置 +1；当前重置直接删除非归档行，`message.sync_epoch` 列暂未参与查询（预留给未来的 `message_location`） |
| `folder.last_scan_kind/at` / `last_error` | 最近一次同步类型、时间与错误（v18），供面板与排障；UIDVALIDITY 重建记 `reset`，`guard:*` 会保留到下一次健康对账 |
| `pending_flag` | 本地已读/未读待推送队列（v18）；`markRead` 先落库再联网，`flushFlags` 成功才删行 |
| `sync_pass` | 每轮文件夹/对账同步的摘要（v18），每账户保留 300 条；只读诊断，不参与决策 |
| `folder.total_count` | 通常是**本地**行数；整树刷新（`refreshFolders`）时会临时写入服务端 STATUS 封数，下一次计数更新恢复本地行数 |
| `message` UNIQUE(folder_id, uid) | 重复同步只更新 flags/摘要，不覆盖正文 |
| `message.body_text/body_html` | 同步时预下载；`idsNeedingBody` 判断是否缺 |
| `attachment.part` | BODYSTRUCTURE part 号，下载时免一次结构查询 |
| `setting.attachFlagsV6:<accountId>` | 附件标记一次性修正完成 |
| `setting.recipientNamesV1:<accountId>` | 收件人姓名一次性修正完成 |

FTS5 的触发器挂在 `message` 的 INSERT/DELETE/UPDATE 上；删文件夹必须先显式删 message。

## 17. 错误与恢复

- 逐文件夹隔离：`syncAll`、`refreshAttachmentFlags`、`refreshRecipientNames`、
  `bodyBackfillLoop` 都是「单箱失败记日志、继续下一个」。
- `recover()`：状态置 `error`；连接还在 → 保留连接并启动轮询/对账；连接没了 → 退避重连。
- 一次性修正的 marker 只在**本轮零失败**时写入，避免漏掉的旧行永远不被修。
- 附件/正文下载失败向上抛给 IPC，由 UI 的 `showNotice` 展示，不静默吞错。
- 日志：`electron-log` → `%APPDATA%/maildesk/logs/main.log`（5MB 轮转）。

## 18. 诊断与自测

| 环境变量 | 作用 |
| --- | --- |
| `MAILDESK_SYNC_DEBUG=1` | 打印 `[sync] scan` / `[sync] folder`（含 `selectMs` / `fetchMs`）/ `[sync] body batch` 明细 |
| `MAILDESK_BODY_CHUNK=<n>` | 正文每块封数（20–500，默认 200）；慢链路/易超时可调小 |
| `MAILDESK_ATTACHMENT_CHUNK=<n>` | 附件下载窗口字节数（256KB–8MB，默认 2MB）；公司网关掐大响应时调小（如 262144） |
| `MAILDESK_DATA_DIR=<dir>` | 指向隔离库，避免污染真实数据 |
| `MAILDESK_SELFTEST=1` | 主进程跑数据层自检并退出 |
| `MAILDESK_TEST_EMAIL/HOST/PORT/PASSWORD` | 自检用的临时账户 |
| `MAILDESK_SEED_EMAIL` / `MAILDESK_SYNC_EMAIL` | 预置/指定同步自检账户 |
| `MAILDESK_IMAP_OP='delete\|主题'` / `move\|主题\|目标` / `folders` / `peek\|箱` / `moveall\|源\|目标` / `append\|邮箱` / `appendfile\|文件` / `raw\|UID` / `unseen\|` / `probe` / `flag\|主题` / `deleteuid\|主题\|箱` | 服务器侧诊断 |
| `MAILDESK_UIDCHECK_EMAIL=<邮箱>` | 比对服务端 UID 与本地库 |
| `MAILDESK_FETCH_BODY=<messageId>` | 触发一次正文懒加载并打印附件元数据 |

注意：

- `MAILDESK_SELFTEST` 跑的是 `out/main`，**先 `npm run build` 再跑**，否则测的是旧包。
- 主进程有单实例锁：跑自检/截图前先停 dev，否则新实例静默退出。
- 自检会往库里写测试账户，跑完记得清理（或用 `MAILDESK_DATA_DIR`）。
- ~~**服务器健康诊断**（设置 → 同步）~~：2026-12-03 已从源码下线（入口、IPC、`net/diagnostics.ts`、`ServerDiagnosticsDialog` 全部移除）；设计与检查项只保留在 `docs/diagnostics.md` 作历史记录。
- 正文并发数不是环境变量，而是设置项 `bodyConcurrency`（设置 → 同步）；`MAILDESK_BODY_CONCURRENCY` 已移除。

## 19. 已知坑与未做

### 已知坑

- **QQ 幽灵 UID**：EXISTS/UID 列表里会多出一个 `fetchOne` 拿不到、也没有 Message-ID 的空 UID；
  服务端封数与本地行数差 1 属正常，靠对账/增量推进游标。
- **QQ 的 MOVE 不带 UIDPLUS**：`uidMap` 为空，目标 UID 只能靠对账重新枚举。
- **QQ 多 UID EXPUNGE 会漏删**：必须复查 + 逐封补删。
- **UID 空洞**：回溯游标不能看 MIN(uid)；收件箱/其他箱子的 UID 跨度仍会大于实际封数，
  但进度在 fetch 结束时会补满（第 6 节），不会停在 183/200。
- **bigint**：`mailbox.uidValidity/uidNext` 是 bigint，必须 `Number()` 后再绑 SQLite。
- **`\Noselect` 容器**：已处理——刷新时强制 `enabled = 0`，`syncFolder` 见到 NaN UID 体系直接跳过；
  历史库里被误开的容器会在下一次整树刷新时关掉。
- **非收件箱的变化延迟**：文件夹树的 STATUS 每 15 分钟才取一次（或深度扫描/手动同步），
  其他箱子的服务端删除/移动/已读最晚约 15 分钟才对齐；收件箱仍按 3 分钟一轮检查。
- **删除文件夹**：先删 message 再删 folder，否则 FTS 留残影。
- **列表摘要**：头部落库时没有正文，摘要为空；等 `bodiesDone` 后刷新。
- **纯文本里夹带的 CSS**：有些发件平台（营销 / 企业签名模板）把 `<style>` 的内容原样拼进
  `text/plain`，摘要会变成 `body { color: ... }`。`toSnippet()` 认「花括号里有 CSS 属性」的特征，
  再按 `@media` 嵌套块 → `选择器 { 声明 }` → 裸露声明与注释的顺序整段清掉；普通正文里的
  `注意:`、`{请查收}` 不受影响。历史数据靠迁移 v17 把带花括号的摘要置空，下一次同步
  `repairSnippets()` 用已落库正文本地重算（2026-12-07）。

### 未做（按优先级）

1. QRESYNC/CONDSTORE 增量已接（P2）；但只有 CONDSTORE 的服务器上，删除仍靠对账的 UID 差集；
   每 5 轮的深度对账仍会枚举 `1:*`，作为安全网保留。
2. UIDVALIDITY carry 已接（P3，迁移 v19）：正文/已读/星标/附件缓存按 RFC Message-ID 认领；
   没有 Message-ID 或 carry 正文为空的邮件仍会重新下载，`message.sync_epoch` 暂未使用。
3. 无 UIDPLUS 的移动已加 `pending_move`（迁移 v20）：本地行先搬到目标、对账认领/回滚；
   pending 期间不允许二次移动/移动进本地账户，认领前永久删除只清本地（服务器副本可能残留）。
4. 多账户并发与跨账户隔离的端到端自动化仍未覆盖；现有单测覆盖单账户首次连接落库、协议回放与数据库层故障注入。
5. 真实 Provider 的 QRESYNC / 虚假 QRESYNC / 大附件矩阵仍需真机手测（QQ 幽灵 UID、iCloud 等）。

## 20. 变更记录

| 日期 | 变更 |
| --- | --- |
| 2026-11-25 | 候选查询（缺正文/附件标记）按账户收口，后台链加账户校验，修多账户跨账户串号 |
| 2026-11-25 | bootstrap/syncNow 外层兜底、逐文件夹隔离、`recover()`，单个坏文件夹不再卡死引擎 |
| 2026-11-25 | 首次同步只按本地 UID 修正收件人姓名；一次性 marker 改按账户；两步移入后台链 |
| 2026-11-25 | 头部落库后先发 `messages` 让列表出现，正文下完再发 `bodiesDone`；游标先推进 |
| 2026-11-25 | 对账两段式：LIST STATUS 快照未变化则跳过全量扫描，每 5 轮深度扫描 |
| 2026-11-25 | `reconcile` 事件新增 `folders`，只删文件夹时也能让侧栏重拉 |
| 2026-11-25 | 文件夹树刷新降频到 15 分钟（手动同步/进程首轮例外），其余轮次只问收件箱 STATUS |
| 2026-11-25 | 进度分母用 `mailbox.exists` 夹一次，fetch 结束补满，修 UID 空洞下的 N/M |
| 2026-11-25 | `\Noselect` 容器强制关闭；`syncFolder` 见到 NaN UID 体系直接跳过，不再写无效游标 |
| 2026-11-25 | 新增只读 `sync:overview` / `sync:reconnect` 与「同步状态」面板契约；事件补 `accountId` |
| 2026-11-25 | 空箱子不再发 `0 / N` 进度；时间线合并同类进度、丢弃 0 进度，空箱子回溯显示「无历史」 |
| 2026-11-25 | `state.folder` 在 `idling`/`disconnected` 时清空，状态事件不再带上一次的文件夹名 |
| 2026-11-26 | 内嵌图上限 2MB/8MB → 10MB/16MB（2MB 是 base64 尺寸，卡死整封 2MB+ 的纯图片宣传邮件），跳过时落日志；`body_html` 上限 2MB → 24MB 并在截断时告警；`fetchBody` 兜底取整封前 2MB |
| 2026-11-26 | 同步提速：历史回溯批次 200 → 500；正文移出关键路径（>150 封走后台链）；正文链最多 3 条连接并行（`MAILDESK_BODY_CONCURRENCY`，默认 3，失败退回单连接）；`fetchBody` 改走 BODYSTRUCTURE + part，内嵌图不再丢；手动同步不再强制全量 UID+FLAGS 扫描；`[sync] folder` 加 `selectMs/fetchMs`、`[sync] body batch` 打印并发与耗时 |
| 2026-11-26 | 附件系统重做：落 `attachments/<messageId>/<attachmentId>/<文件名>` 缓存（1GB LRU）、流式写盘、独立连接且不进 `schedule()` 队列、打开邮件即静默预取（>200MB 跳过）；保存/打开/预览全部走缓存（`copyFile` / `openPath` / `readFile`），不再重新联网 |
| 2026-11-26 | 附件下载显式 `chunkSize: 32MB`（imapflow 默认 64KB，50MB 附件要 ~1000 次往返，实测 6 分钟只走 286KB → 改后 17.6 秒）；加 60s 无字节的卡死兜底 |
| 2026-11-27 | 清理 dead code：删除已无人调用的 `parseBody()` / `ParsedBody`（正文早已统一走 BODYSTRUCTURE + part）与 `mailparser` 依赖，行为不变 |
| 2026-11-27 | 附件缓存随删除清理：永久删除邮件 / 删除文件夹 / 删除账户 / UIDVALIDITY 清空重拉时 `dropMessageCaches(ids)` 删除 `<messageId>` 目录，不再只靠 1GB LRU 兜底 |
| 2026-11-27 | 批量写入改事务：`saveIncoming` 的每批 upsert 与 `setMessageBody`（正文 + 附件元数据）都在 `transaction()` 里，避免半截状态并减少提交开销 |
| 2026-11-27 | 附件下载从 `engine.ts` 拆到 `sync/attachment-download.ts`（`AttachmentDownloader`），行为不变；engine 只保留三个转发方法 |
| 2026-11-27 | 历史修补（附件标记 / 收件人姓名）拆到 `sync/maintenance.ts`；顺手修正附件标记 marker 写错 key（无候选时写成了全局 key，导致每个账户每轮都重跑） |
| 2026-11-27 | 文件夹清单与收件箱 STATUS 刷新拆到 `sync/folder-refresh.ts`，engine 只接状态回调；engine 2065 → 1730 行 |
| 2026-11-27 | 正文链（补齐 / 分块并发 / 内嵌图）拆到 `sync/bodies.ts`（`BodySync`），进度与事件通过 `BodySyncContext` 注入；engine 1730 → 1429 行 |
| 2026-11-27 | 对账扫描拆到 `sync/reconcile.ts`，engine 只保留「何时对账 / 选哪些文件夹 / 快照更新」；engine 1429 → 1273 行 |
| 2026-11-27 | 同步层日志从 `console.*` 改为 electron-log（`logger.info/warn/error`），事件与错误开始落 `main.log`；`parse.ts` 保持 console（纯模块，单测不引 electron） |
| 2026-11-27 | 正文分块逻辑抽到 `sync/body-chunks.ts` 并补单测；新增搜索单测（LIKE 转义 `%` `_`、中文子串、cc 命中、时间倒序），测试总数 24 → 33 |
| 2026-11-28 | 新增加密方式 `starttls-insecure`（强制 STARTTLS 升级 + 跳过证书校验，给公司自签名证书用）；§4.2 补五种 security 的传输 / doSTARTTLS / 证书校验对照表 |
| 2026-11-28 | 按实现审计修正文档：退避从 2s 起、回溯每批 500、UIDVALIDITY 先重拉窗口、bodiesDone 每批发、附件预取按单附件 200MB 判断、定时器注册时机、`folder.total_count` 与服务端 STATUS 的关系、`MAILDESK_IMAP_OP` 补全 |
| 2026-11-29 | 正文链提速：并发 3 → 5（上限 6）、每块 100 → 200（`MAILDESK_BODY_CHUNK`）；worker 空闲每 60s 发 `NOOP` 保活、`socketTimeout` 120s → 40s、坏块对半拆开重试两次；`syncFolder` 刚取到的 BODYSTRUCTURE 通过 `BodySync.seed()` 复用，省掉每块一次结构往返 |
| 2026-11-30 | 60s 轮询范围从「仅收件箱」扩大到所有已启用且同步过的文件夹（`pollInbox` → `pollFolders`，逐箱子隔离失败）；收件箱/其他文件夹的首屏窗口统一走 `syncLimit()` |
| 2026-11-30 | 附件预取改为可配置：`attachmentPrefetch`（默认开）/ `attachmentPrefetchMaxMb`（默认 0=无上限，可选 1 / 10 / 0）替代写死的 200MB；两项设置补进 `settingsSchema`（连同此前漏掉的 `fitWidth`） |
| 2026-11-30 | 附件管理页：`attachment.cached_at`（迁移 v11）、下载/缓存命中写标记、LRU 与列表懒校验清标记；预取增加 `attachments:state` 状态事件与 `source: "prefetch"` 进度；新增 `attachments:list / download / locate` |
| 2026-11-30 | 弱网稳定优先：主连接 30s 健康检查（半开 socket 自愈）、`usable` 检查贯穿轮询/对账/同步循环；`syncFolder` 每批落库即推进游标并在瞬时错误上就地重试 3 次；附件下载整段重试 5 次（含 stalled）；正文链换 3 轮连接继续剩余块；worker `socketTimeout` 40s → 90s、连接/问候超时 15s → 30s |
| 2026-11-30 | 新增服务器健康诊断（`net/diagnostics.ts`，设置 → 同步入口）：15 阶段只读体检 + `.log`/`.json` 报告，覆盖 DNS/TCP/TLS 证书/登录/能力/文件夹/STATUS/SELECT/NOOP 抖动/FETCH/传输/QUOTA/额外会话；详见 `docs/diagnostics.md` |
| 2026-12-01 | 内嵌图可诊断/可修复：跳过日志带 part/MIME/尺寸/原因（too-large / missing-part / empty / total-cap），多 part FETCH 漏图时单独补取；打开残留 `cid:` 的邮件只补 `body_html`，不重写附件表；`buildInlineImages` 抽到 `parse.ts` 并补单测 |
| 2026-12-01 | 正文并发与预下载范围改为设置项 `bodyConcurrency`（1–6，默认 5）/ `bodyPrefetchDays`（0=全部）；移除 `MAILDESK_BODY_CONCURRENCY`；附件预取复用正文 worker 0，避免并发调高后与正文链抢同一条连接 |
| 2026-12-01 | 对账去重：手动同步后 60s 内的定时轮跳过（队列串行时会晚 1s 重复扫描）；`reconcile` 日志补 `reason` 与最多 8 条 `文件夹#UID` 样本，便于定位 `flags` 反复出现 |
| 2026-12-01 | 附件下载窗口 32MB → 2MB（`MAILDESK_ATTACHMENT_CHUNK` 可覆盖，256KB–8MB），失败重试时窗口对半缩小；失败日志带 chunkSize / elapsedMs / bytesPerSecond。公司网关按响应时长掐流时，32MB 窗口会让 24.5MB 附件每次卡在一半（stalled），2MB 窗口约 15s/次，绕开阈值 |
| 2026-12-01 | 新邮件自动预取附件：增量同步/对账收到新邮件后，等正文写库再串行下载附件；首次同步、UIDVALIDITY 重建、历史回填不触发。自动预取只走 worker 连接（避免与同步持锁的主连接互等），网关拒绝额外会话时静默跳过。**打开邮件不再预取附件**，只在手动保存/预览/打开时按需下载 |
| 2026-12-01 | 附件状态统一：`attachments:state` 带 `source` / `error` / `canceled`，下载管理器快照改为「进行中（自动+手动）+ 最近 20 条手动历史」；正文 chips、标题栏浮层、附件管理页共用同一套状态与优先级，自动预取完成/失败不进浮层历史 |
| 2026-12-01 | 文件夹右键：`markFolderRead`（服务端 `STORE 1:* +FLAGS \Seen` + 本地一次 SQL）、`emptyFolder`（`messageDelete("1:*")` + 复查剩余 UID，确认服务器为空后才清本地）；新增 `folders:mark-read / folders:empty` |
| 2026-12-02 | 自动存档（本地归档）：`message.archived_at`（迁移 v12）、`sync/archive.ts` 先缓存正文与全部附件再删服务器副本；对账跳过归档行、已读不再推送、移动用合成负数 UID；附件 LRU 保护归档邮件；规则存 `setting`，每 6 小时自动检查；新增 `archive:rule/save/preview/run` |
| 2026-12-02 | MailDesk 本地账户（迁移 v13）：`account.kind='local'` 隐藏账户 + `folder.local=1` 的收件箱 / 已发送 / 自建文件夹；归档改为搬进本地收件箱（`archiveIntoLocalFolder`），新增 `folders:local / create-local`；删除虚拟「本地归档」聚合接口 |
| 2026-12-02 | 跨账户移动：服务端→本地走 `moveToLocalFolder`（先缓存正文与附件再删服务器副本），本地→服务端用 `sync/eml.ts` 重建 MIME 后 `APPEND`，本地→本地直接改行；`moveMessages` 按来源/目标 local 分组；本地账户删除直接清库 + 附件缓存 |
| 2026-12-02 | 侧栏「清空文件夹」改为移到已删除：新增 `trashAllFolder`（整箱 `moveMessages` 到垃圾箱，可恢复）与 `folders:trash-all`；`folders:empty` 保留为邮箱管理页的永久删除 |
| 2026-12-02 | 新增复制：`messages:copy` / `manager.copyMessages`，本地复制行 + 附件缓存、服务端 COPY、本地→服务端 APPEND 后建镜像；右键「移动到…」改为 移动/复制 两项 + 目标文件夹弹窗 |
| 2026-12-03 | 服务器健康诊断下线：删除 `net/diagnostics.ts`、`ServerDiagnosticsDialog`、`diagnostics:run / cancel / progress / copy` 通道与 `Diagnostic*` 类型，设置 → 同步不再有入口；`docs/diagnostics.md` 仅作历史记录保留 |
| 2026-12-04 | 标题栏下载浮层下线（渲染层删除 `DownloadsPopover` 与标题栏触发键），主进程下载管理器与 `attachments:downloads / clear-downloads / reveal` 通道保留。附件管理页新增「下载中」筛选：`manager.listAttachments` 在 `status = "downloading"` 时把进行中（`downloading` + `prefetching`）的附件 id 集合传给 `db/attachments.ts` 与库内行取交集，空集合不查库直接返回空页 |
| 2026-12-07 | MailDesk 本地回收站（迁移 v14）：新增 `local-trash`（`role='trash'`）。`trashAllFolder` 不再拒绝本地文件夹（搬进本地已删除，走 `moveMessages` 本地→本地）；`manager.deleteMessages` 对本地账户的非永久删除改为先移进本地已删除，永久删除 / 已在已删除里的才删库；本地「已删除」的「永久删除全部」由渲染层取 id 列表后走永久删除 |
| 2026-12-07 | 摘要不再显示 CSS：`toSnippet()` 增加「纯文本里夹带样式」的清洗（条件注释、未闭合 `<style>`、`@media` 嵌套块、`选择器 { 声明 }`、裸露声明与注释），修公司/营销邮件列表摘要变成 `body { color: … }`；迁移 v17 把带花括号的摘要置空，由 `repairSnippets()` 本地重算，不重新联网 |
| 2026-12-08 | 修附件「取消后重试失败」：取消标记从下载器级 Set 改为每次尝试的局部标志，`run()` 不再用上一次的标记拦截新任务；`cancel()` 同步把 job 从任务表摘掉（旧 job 的 `finally` 只在仍是当前任务时删除），重试立刻新建；同时避免旧流的 catch 在标记被清后误发 `error` 留下「失败」项 |
| 2026-12-07 | 内存收敛：`repairSnippets()` 每批 500 → 50（仍是最多 1 万封，老数据首启不再把 500 封 HTML 正文同时读进内存）；下载管理器 `downloads` 只保留进行中任务，完成 / 失败 / 取消即移除（标题栏下载浮层已下线，`attachments:downloads` 不再返回手动历史） |
| 2026-12-13 | 无 UIDPLUS 的移动保护（P3，迁移 v20）：MOVE 无 COPYUID 时本地行先搬到目标（负数合成 UID）并写 `pending_move`，正文/附件/已读保留；对账目标箱按 RFC Message-ID 回填真实 UID，源箱仍能看到则搬回（移动失败）。vanished 计算跳过负数 UID；pending 行不允许二次移动/移动进本地账户，永久删除只清本地。新增 `pending.test.ts`（3 例） |
| 2026-12-13 | 删除守卫与 UIDVALIDITY carry（P3，迁移 v19）：`sync/guards.ts` 在扫描不完整、服务器返回空列表、缺失过半（本地 ≥20 封）时拒绝批量删除，写 `guard:*` 并发 `guard` 事件（界面中性提示）；`message_carry` / `attachment_carry` 在重置前保存正文/已读/星标/附件元数据，`saveIncomingWithCarry` 按 RFC Message-ID 认领并复用旧 `message.id`，附件缓存路径不变；回溯到底/30 天清理残留。新增 `guards.test.ts`、`carry.test.ts`（8 例） |
| 2026-12-13 | QRESYNC/CONDSTORE 增量（P2）：新增纯决策 `sync/plan.ts` 的 `planPass()`（reset / bootstrap / delta-qresync / delta-condstore / delta-full / noop，11 例单测）；连接开启 `qresync: true`，`syncFolderOnce` 用持久化 `highest_modseq` 作为 `changedSince`，SELECT 期间的 VANISHED/FLAGS 由全局 `expunge`/`flags` 监听器落库；无 QRESYNC 时用 `CHANGEDSINCE` 补标志，删除仍交对账；`openInboxForIdle` 重连时带基线；服务器事件 200ms 合并成一次计数刷新并补发 `reconcile` 事件；本地 MOVE/DELETE/整箱已读/归档删除期间用 `withoutServerEvents()` 暂停事件处理，避免和本地行改序。新增 `updateFlagsByUid` / `deleteMessageByUid` 与 pitfalls 条目 |
| 2026-12-13 | 共库修复：Electron/Tauri 共用过 `%APPDATA%/maildesk/maildesk.db`，Tauri 已把 `user_version` 推到 19，Electron 的迁移循环会跳过 v18，启动报 `no such table: pending_flag`。`openDb` 增加 `ensureSyncFactsSchema()`，按列/表存在性幂等补 v18 结构并打印 `[db] schema ahead of this build`；随后把 `user_version` 对齐到本分支迁移数（Tauri 已改用独立目录 `%APPDATA%/maildesk-tauri`）。新增 `schema-ahead.test.ts`。长期需给两分支分开数据目录或统一迁移链，见 `docs/pitfalls.md` |
| 2026-12-13 | 面板读持久化扫描事实：`sync:overview` 的 `FolderSyncSnapshot` 补 `syncMode/lastScanAt/lastError/highestModseq`，`AccountSyncSnapshot` 补 `pendingMoves`（按账户统计）与 `recentPasses`（最近 12 条 `sync_pass`，解析 `result` 的 `added/fetched`）。只读 SQLite，不新增 IMAP 请求；删除守卫的 `guard:*` 在文件夹状态列显示「已拦截删除」。新增 `folderSyncStates()` / `recentSyncPassSummaries()` / `countPendingMovesForAccount()` |
| 2026-12-13 | 面板与引擎对齐：`toStoredMode()` 让 UIDVALIDITY 重建记成 `mode=reset`（此前执行器先置空 facts，规划器只给 bootstrap，重建被误记成全量）；`FolderSyncSnapshot` 增 `syncEpoch`；扫描成功只清非 `guard:*` 错误，守卫错误保留到下一次健康对账；启动时 `abandonIncompletePasses()` 把悬挂 pass 标成 `interrupted`；`recentSyncPassSummaries()` 优先保留非 noop、未知模式回 `null`；渲染层新增文件夹「模式」列、状态列优先显示活动、统计分两行、诊断 kind 中文化；守卫 Toast 每文件夹 10 分钟节流 |
| 2026-12-13 | 修复 pending_move 重复行：增量/回溯可能比对账先看到目标箱副本，`saveIncomingWithCarry` 改为插入前按 RFC Message-ID 认领 pending（复用原行正文/附件/已读），已有重复 UID 行时保留 pending 行删除重复；`reconcileAccount` 在浅对账跳过早退前对所有启用文件夹跑 `settlePendingMoves()` 兜底，命中记 `[sync] pending move settled`。imapkit 回放实测暴露 |
| 2026-12-13 | 同步状态从对话框改为画布单例页签：`sync:overview` 只在页签激活时每 1s 轮询，切走即停；入口仍是侧栏状态行 / 设置 / 标题栏状态键，但打开的是文档页签（`SYNC_TAB_ID`）。面板数据契约不变，布局改为 880px 版心、多账户分段切换、指标网格与可折叠事件 |
| 2026-12-13 | `sync:overview` 增加 `eventLoop`（`monitorEventLoopDelay`，10ms 分辨率、5 分钟滚动窗口的 p50/p95/p99/max/samples）：只读指标，供同步状态页底栏与 P4 进程拆分判断；采样在 `app.whenReady` 里启动，定时器 unref，不阻止退出 |
| 2026-12-14 | 多账户反馈闭环（初次连接体验 F1）：`progress` 事件补 `accountId`（此前只有 `backfill/bodies/messages` 有，进度会串账户）；新增 `folders` 事件，`refreshFolders()` 返回 `{added, removed}` 并在有增删时发事件，空邮箱首轮也能立刻建树；`sync:status` 接受可选 `accountId`，按账户返回状态；渲染层 `use-sync-feed` 改为按账户分桶（`AccountSyncFeed`）并只投影当前账户，新增账户后自动切过去；时间线合并同一账户连续的 `selecting`、`state` 去重按账户比较 |
| 2026-12-14 | 添加账户向导（初次连接体验 F2）：新增 `accounts:discover`（登录 + LIST/STATUS，不 SELECT/FETCH、不落库，结果内存缓存 10 分钟）；`accounts:create` 接受 `enabledPaths` / `syncDays`，用 `seedDiscoveredFolders()` 预置 folder 行（侧栏首连前建树、勾选不被刷新覆盖）；`account.sync_days`（v21）给 backfill 设时间边界，超出范围的批次不再入库并结束该箱 |
| 2026-12-14 | 首次同步状态机（初次连接体验 F3）：迁移 v22 新表 `first_sync`；`bootstrap()` 按该行门控，`firstSyncFlow()` 分 `connecting → discovering → inbox → folders → backfill → ready`，收件箱优先、其余文件夹只取头部（`firstSyncActive` 时只有收件箱内联正文）、发现阶段种入 STATUS 快照（不再首轮后 3 分钟重复深度枚举）、回溯在后台跑完后才 ready；阶段失败保留进度并从该阶段续跑；`syncFolderOnce()` 返回本轮新增数供 `messages_fetched` 累计；新增 `first-sync` 事件、`SyncStatus.firstSync` 与 `AccountSyncSnapshot.firstSync` |
| 2026-12-14 | 账户删除链路加固：`engine.stopAndDrain()` + `stopAccountSyncAndWait()` 在删库前等队列/回溯收尾（最多 5s），删除失败恢复同步；删除后 `refreshTrayTooltip()` 立刻刷新未读数；渲染层关掉该账户的邮件页签、清搜索/列表缓存；同步状态页事件始终按当前账户过滤（单账户也不显示已删账户的残留事件） |
| 2026-12-14 | 首次同步打磨（F4）：v23 `first_sync.paused`，新增 `sync:pause-first` / `sync:resume-first`（暂停后 `bootstrap()` 只置 disconnected、不启动回溯；恢复清标记换新引擎从当前阶段续跑）；完成事件带 `durationMs`；失败态卡片可重试/改账户；同步状态页账户切换器与账户卡显示首次同步进度 |
| 2026-12-14 | 自动存档进度：`runArchive` 增加 `onProgress`（每封 + 结束），引擎 hooks 新增 `emitArchiveProgress`，manager 新增 `broadcastArchiveProgress` → `archive:progress` 只发窗口；`archiveCandidates` 补 `subject` 供进度文案。归档逐封 await，不阻塞主进程事件循环 |
| 2026-12-14 | 归档引擎化修复：候选加 `folder.enabled=1`；`deleteServerCopy` 检查 `messageDelete` 返回值（false 时确认服务器确实已不存在，否则整封失败）；归档后清 `pending_flag`、写 `sync_pass(kind='archive')`、`openInboxForIdle()`；手动/定时共用 `archiving` 互斥；bootstrap/syncNow/重连后补跑归档检查 |
| 2026-12-14 | 无 UIDPLUS 的归档删除加预检（方案 D）：`deleteServerCopy` 先 `SEARCH DELETED`，存在其它待删除邮件或查询失败时跳过该封，确认干净后才 `EXPUNGE` |
| 2026-12-14 | 批量清空文件夹：服务器按 500 UID 分批删除/复查并推 `folders:empty-progress`；本地按 800 行分批删行；失败以服务器复核结果为准；清空后清 `pending_flag` 与 carry；新增 `folders:empty-local`；占用统计改用 `message.body_bytes`（v24），不再扫正文 BLOB |
| 2026-12-14 | 清空文件夹收尾：`emptyPromise` 互斥、`sync_pass(kind='empty')`、`folder.last_error`、本地清空进度、面板「清空中」；附件下载完成复查消息存在性，避免清空后缓存复活 |
| 2026-12-14 | 归档 / 清空支持安全点停止（`archive:stop` / `folders:empty-stop`）：当前一封/一批结束后收尾，未处理部分保留，结果带 `stopped` 而不计入失败 |
| 2026-12-15 | 附件系统审计修复（`docs/attachments-audit.md`）：LRU 保护改为 `protectedMessageIds`（归档 + 本地文件夹），保护查询失败 fail-closed，prune 只统计真正删除的文件并跳过 `.part`、下载后防抖 5s 合并；归档与复制到本地统一经下载器校验缓存文件；`setMessageBody` 保留附件 id / `local_path` / `cached_at`；复制到本地缓存失败回滚新行；`cancelAttachmentDownload` 支持预取、`AttachmentDownloader` 任务级取消 + 引擎 `stop()` 的 `cancelAll()` 补发 `canceled`；新增 `attachments:state` 的 `removed` 事件；附件页状态筛选先校验后出页/计数（并发 20）；0 字节附件可缓存；`saveAll` 返回 `savedIds/failedIds` |
| 2026-12-15 | 记录「新邮件自动预下载」核心场景（外出发大附件、公司电脑 IDLE 到达即预取，保存零网络拷贝）与已知边界（重启不续跑、失败不自动重试、`workerOnly` 静默跳过，详见 `docs/attachments-audit.md` §1.1） |
| 2026-12-15 | 首次连接期间不放开附件预取（S6）：存在未完成 `firstSync` 时 `autoPrefetchReady` 保持 false（含后台回溯阶段与 `syncNow`）；到达的新邮件登记 `pendingAutoPrefetch`，`finishFirstSync()` 置 ready 后 `flushPendingAutoPrefetch()` 补预取；历史邮件不预取 |
| 2026-12-15 | 附件预取可靠性（S1–S4）：待预取队列持久化（`setting` 的 `attachmentPrefetch:<accountId>`），重启续跑；失败退避重试、连接恢复/手动同步立即重试；worker 不可用计为失败；超限跳过条目在设置变化后重试；新增 `db/attachment-prefetch.ts` |
| 2026-12-15 | 附件页 UI/UX 修复（`docs/attachments-audit.md` §1.3）：删除本地副本成功后把附件写进队列 `skipAttachmentIds` 防止预取下回来；本地清空 / 本地永久删除 / 删本地文件夹补发 `messages` 事件供附件页刷新；打开/预览/另存优先 `local_path`；删除缓存失败不再清库标记 |
| 2026-12-16 | 附件批量操作（`attachments:batch-download / batch-save / batch-remove / batch-cancel / batch`）：会话级串行执行器复用单条链路；运行期间 `pauseAutoPrefetch` 暂停所有账户启动新预取邮件，结束 `resumeAutoPrefetch` 恢复；见 §7.1 |
| 2026-12-16 | 自动存档按账户区分归档文件夹（迁移 v25）：`folder.archive_account_id` + `ensureArchiveFolder(account)`，归档目标从共享 `local-inbox` 改为账户专属文件夹；旧共享归档在来源账户唯一时迁入；账户删除保留文件夹并解除绑定 |
| 2026-12-16 | 迁移 v26：删除本地固定 `local-inbox` / `local-sent`（残留邮件落通用 `local-archive`）；侧栏按当前账户过滤归档文件夹；新增 `folders:ensure-archive` 供本地已删除复原 |
| 2026-12-16 | 账户归档文件夹允许删除（界面二次确认，主进程只拒绝重命名）；删除后下次归档 / 复原重建空文件夹 |
| 2026-12-16 | 架构整改第 4 期续：抽出 `sync/empty-control.ts`（清空互斥/停止）；`engine.ts` 1,137 → 1,121 行（相对整改前 3,135 行减少约 64%） |
| 2026-12-16 | 架构整改第 4 期续：抽出 `sync/archive-control.ts`（归档互斥/停止/定时触发）；`engine.ts` 1,159 → 1,137 行（相对整改前 3,135 行减少约 64%） |
| 2026-12-16 | 架构整改第 4 期续：抽出 `sync/message-facade.ts`（已读登记/移动/整箱已读/本地变更刷新/进入 IDLE）；`engine.ts` 1,201 → 1,159 行（相对整改前 3,135 行减少约 63%） |
| 2026-12-16 | 架构整改第 4 期续：抽出 `sync/lifecycle.ts`（定时器/重连调度/兜底轮询）、`sync/condstore.ts`、`sync/body-fetch.ts` 与 `sync/snapshot.ts`；`engine.ts` 1,362 → 1,201 行（相对整改前 3,135 行减少约 62%） |
| 2026-12-16 | 架构整改第 4 期续：抽出 `sync/reconcile-account.ts`（账户级对账编排）、`sync/pending-flags.ts`（待推送已读推送/清理）与 `sync/server-events.ts`（VANISHED/FLAGS 落库与合并上报）；`engine.ts` 1,555 → 1,362 行（相对整改前 3,135 行减少约 57%） |
| 2026-12-16 | 架构整改第 4 期续：抽出 `sync/first-sync-flow.ts`（首次同步状态机与暂停/恢复）；`engine.ts` 1,697 → 1,555 行（相对整改前 3,135 行减少约 50%）。服务器事件/重连、对账与待推送标志仍在引擎内 |
| 2026-12-16 | 架构整改第 4 期续：再抽出 `sync/prefetch.ts`（自动预取队列/重试/暂停）与 `sync/backfill.ts`（历史回溯与旧数据修补）；`engine.ts` 2,115 → 1,697 行（相对整改前 3,135 行减少约 46%）。首次同步状态机、服务器事件/重连、对账与待推送标志仍在引擎内 |
| 2026-12-16 | 架构整改第 4 期续：抽出 `sync/connection-host.ts`（主连接/worker 连接、健康检查与断开回收，事件与重连调度回调回引擎）与 `sync/sync-pass.ts`（`syncFolder` / `syncFolderOnce` 含断流重试）；`engine.ts` 2,478 → 2,115 行。预取、回溯、首次同步状态机与对账仍在引擎内 |
| 2026-12-16 | 架构整改第 4 期：`WorkTracker` 追踪 queue/backfill/archive/empty 分组，`stopAndDrain` 改等全部登记工作并追加等待附件下载 `whenIdle()`；退出链路改为 `before-quit` 阻止退出 → `stopSyncAndDrain(5s)` → `closeDb()` → `app.quit()`；消息写操作拆到 `sync/message-ops.ts`，归档轮次拆到 `sync/archive-pass.ts`，清空轮次拆到 `sync/empty-pass.ts`（`engine.ts` 3135 → 2478 行，语义不变）。连接主机与 `syncFolderOnce` 轮次仍未拆 |
| 2026-12-16 | 架构整改第 2 期：`sync/manager.ts` 拆为 `events.ts`（事件订阅，广播由组合根注入）、`engine-registry.ts`（引擎生命周期/预取开关/状态）、`attachment-service.ts`（下载与附件查询）、`operations.ts`（消息/文件夹操作与归档规则）、`download-tracker.ts`（纯任务表+节流）、`broadcast.ts`（窗口广播适配）；`manager.ts` 保留兼容导出与组合接线。附件导出层改为 `createAttachmentExporter(deps)` 注入下载/取消/抑制/广播，批量执行器改为 `createAttachmentBatchRunner(deps)`，依赖由 `attachments-runtime.ts` 组装，不再反向依赖 manager |
| 2026-12-18 | 正文进度按封更新：`BodySync.fetch` 每封落库经 `noteBodySaved()` 推进 `done`（150ms 节流），启动/每批结束/收尾按「done + 当前缺口」校准 `total`；同步轮次 `progress.fetched/total` 的 total 取 max(expected, fetched) 且不小于 fetched |
| 2026-12-18 | 自动存档：`ArchiveController` 记录运行状态与进度帧，新增 `archive:state`；`ensureArchiveFolder` 认领删除账户后遗留的同邮箱归档目录（路径 `/Archive/*` + `archive_account_id IS NULL`） |
| 2026-12-18 | 首次同步补全历史进度按真实回溯推进：`FirstSyncController.view/emit` 附带 `backfillDone/backfillTotal`（启用文件夹已落库头部汇总 / max(服务端, 本地)），回溯事件触发 `first-sync` 事件刷新；`FirstSyncCard` 与同步状态页在 backfill 阶段按比例映射到 88%–99% |
| 2026-12-19 | 首次同步 `inbox`/`folders` 阶段不再 `kickBodyBackfill`：正文补齐推迟到进入 `backfill` 由 `startBackfill` 启动，避免与文件夹头部同步抢带宽/主连接锁；`seedBodies` 保留 |
| 2026-12-19 | 文档审计修正：模块表补 `attachment-tail.ts` 并把 `db/messages.ts` 行拆为 `messages.ts` / `message-body.ts` / `message-rows.ts` / `search.ts`；更新「最后同步」日期与 §19 未做项。 |
| 2026-12-19 | 0 字节附件下载不再依赖服务器返回空 part：`AttachmentDownloader.run()` 在 `attachment.size === 0` 时直接 `writeEmptyFile` 原子落空文件并标 `cached`，避免空 part 返回 NIL/省略时 imapflow `download()` 无 content 被当成失败；新增 `attachments-fs.ts` `writeEmptyFile` 及单测 |
