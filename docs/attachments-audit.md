# 附件系统审计（2026-12-15）

> 状态：历史审计记录（2026-12-15 完成，P0 / P1 / P2 修复已落地）；§3 的附件不变量仍然有效，问题表内的文件位置为当时快照，现行代码路径见 `docs/architecture.md`。
>
> 范围：`src/main/attachments.ts`、`src/main/attachments-export.ts`、`src/main/sync/attachment-download.ts`、
> `src/main/sync/archive.ts`、`src/main/sync/engine.ts`（正文/复制/归档调用点）、`src/main/db/attachments.ts`、
> `src/main/db/message-body.ts`（`setMessageBody`）/ `src/main/db/messages.ts`（`duplicateMessage`）、`src/main/sync/attachment-service.ts`（下载服务，manager 为兼容门面）、
> 以及附件页 / 阅读器的状态投影。行为口径以 PRD FR-04.5 / FR-09 / FR-11 与 `docs/attachments-page.md` 为准。

## 1. 现状与结论

主链路是稳的：流式落盘（`.part` 改名）、2MB 分窗 + 瞬时错误重试、stalled watchdog、尾包兜底、
prefetch 去重与 worker-only、删除/清空/删账户后的 `messageExists` 复查、复制/归档前校验缓存文件、
EML APPEND 前校验缓存存在。

审计发现 6 个会丢数据或留下不可恢复孤儿的问题，以及 7 个状态/一致性问题，均在本轮修复；
另有一批性能、文档与测试缺口一并收口。

## 1.1 核心场景：外出前发大附件，公司电脑提前预下载（2026-12-15 用户需求）

> 场景来自用户真实痛点：在家向公司邮箱发大附件邮件，公司邮箱下载被限速约 300 KB/s，一个大附件要等很久。
> 用户让公司电脑常开 MailDesk 并开启「新邮件自动下载附件」：邮件到达公司邮箱的那一刻就开始下载，
> 人到公司后点「保存 / 打开」只是本地 `copyFile`，不再等网络。**这条工作流是附件系统最重要的产品目标之一，
> 后续任何改动都不能让「新邮件到达 → 立即后台下载到缓存」退化。**

### 当前链路（为什么能满足）

1. 公司电脑上的 MailDesk 停在 `idling`：收件箱已选中，imapflow 通过 IDLE 等待；`client.on("exists")` 收到新邮件后立刻排入 `syncFolder(inbox)`（`engine.ts`）。
2. 增量同步落头 → `trackNewMessages()` 登记新 UID（只在账户已有游标、该轮为增量时，避免首次导入全箱附件）→ 正文内联取回写库 → `onBodySaved` → `handleBodySaved` 入队。
3. `drainAutoPrefetch()` 按邮件串行、邮件内附件逐个调用 `AttachmentDownloader.prefetch()`：
   - 只走正文 worker 连接、不回退主连接（避免同步持锁时自锁）；
   - 2MB 分窗 + 瞬时错误 5 次尝试 + stalled watchdog + 尾包兜底，适合公司网关限速/掐流；
   - 落盘走 `.part` 改名，完成写 `cached_at`；
   - 默认 `attachmentPrefetchMaxMb = 0`（无上限，服务器单附件最大 40MB），大附件不会被默认上限跳过。
4. 完成后附件已在 `<userData>/attachments/<messageId>/<attachmentId>/<文件名>`；用户到公司后「保存 / 打开 / 预览」命中缓存，只有本地拷贝。
5. 托盘常驻（关闭窗口最小化到托盘）时主进程与引擎继续运行，链路不断。

### 场景审计发现（S1–S4 已于 2026-12-15 修复，S5 为运行时前提）

| # | 问题 | 影响 | 处理 |
| --- | --- | --- | --- |
| S1 | **重启 / 异常退出后，未完成的预取不会续跑**：`pendingAutoPrefetch` / `autoPrefetchQueue` 只在内存；重启后邮件已在库、`trackNewMessages` 只对「新增 UID」触发，不会重新登记 | 用户下班前发的大附件若下载中途 MailDesk 重启/崩溃/更新，回来后附件仍未下载 | **已修复**：待预取队列按账户持久化到 `setting` 表（`attachmentPrefetch:<accountId>`，见 `db/attachment-prefetch.ts`），新邮件到达即入队、成功后移除；引擎启动加载，首次同步 ready / bootstrap / 手动同步后 drain 续跑，崩溃在下载中途的条目仍在队列里 |
| S2 | **预取失败后不会自动重试**：5 次尝试失败后 `prefetch()` 只记日志并继续下一封；对账/重连/IDLE 不会重新登记这封邮件 | 白天网络抖动一次，大附件就停在未下载，到公司才发现要重下 | **已修复**：条目失败保留在持久化队列，按 30s→60s→…→30min 退避定时重试；连接恢复 / 手动同步 / bootstrap 时立即重试全部失败条目 |
| S3 | **worker 不可用时静默跳过**：`workerOnly: true` 下 `workerClient()` 返回 null 时 `downloadAttempt` 直接 `return null`，不发 `error` 也不重试 | worker 连接被服务端拒绝/临时断开会漏掉预取 | **已修复**：`prefetch()` 返回 `{ failed, skipped, disabled }`，下载返回 null 计为失败进入 S2 重试，不再静默丢弃 |
| S4 | **大小上限 / 开关会让大附件被跳过**：设置 1MB/10MB 上限时大附件直接跳过，改回无上限后也不会补预取 | 用户误设上限时依赖的预取不生效且无提示 | **已修复**：因超限跳过的条目保留为 `skipped`（不轮询）；`settingsSet` 后调用 `notifyPrefetchSettingsChanged()` 清掉跳过标记并立即重试；开关关闭时保留队列、重新开启后继续 |
| S5 | **休眠 / 关机 / 退出进程期间无法预取**：电脑睡眠则连接断、引擎停；唤醒或重启后若是增量新增会补拉，但已损失等待时间 | 公司电脑若自动休眠，用户到家前下载窗口缩短 | 运维前提：公司电脑电源计划设为不睡眠、MailDesk 关闭到托盘而不退出；文档注明 |
| S6 | **首次同步后台回溯阶段曾提前放开预取**（`firstSyncFlow` 进入 backfill 阶段就置 `autoPrefetchReady = true` 并开始 idling）：此时初次拉取/回溯还没结束，新到达邮件会触发附件预取，与首次拉取抢 300KB/s 带宽与 worker 连接 | 新账户首次连接期间收到带大附件的新邮件时，首次拉取变慢 | **已修复（2026-12-15）**：`autoPrefetchReady` 在有未完成的 `firstSync` 时保持 false（含后台回溯阶段与手动同步）；期间到达的新邮件登记到 `pendingAutoPrefetch`，`finishFirstSync()` 置 ready 后 `flushPendingAutoPrefetch()` 统一补预取；首次同步历史拉取的邮件本来就不在增量/对账新增里，不会触发预取 |

## 1.2 初次连接 / 历史回溯期间的带宽优先级（2026-12-15 用户提问）

**问题**：公司邮箱限速约 300KB/s，用户初次连接账户时拉邮件应该最高优先级；如果首次同步拉到带大附件的邮件，
预下载会不会占带宽？

**结论**：
- **首次同步拉到的历史邮件不会触发附件预下载**：`syncFolder` 只在 `incremental = lastSyncedUid > 0 && plan.mode !== "bootstrap"`
  且 `added > 0` 时调用 `trackNewMessages`；首次同步的每个文件夹首轮 `lastSyncedUid = 0`，不进这条分支。
  历史回溯/正文补齐同样不调用 `trackArrivals`。所以 300KB/s 带宽只用于头部 + 正文（含内嵌图）。
- **修复前存在一个窗口（S6）**：首次同步进入后台回溯阶段后 `autoPrefetchReady` 立即置 true 并开始 IDLE/对账；
  此后新到达的邮件（不是历史邮件）会走增量/对账新增触发预取，和尚未结束的历史回溯抢带宽。
  对「新账户首次连接期间刚好收到大附件邮件」的场景会有影响。
- **修复后（2026-12-15）**：
  - 有未完成 `firstSync`（含暂停后恢复、续跑）时 `autoPrefetchReady` 始终 false：构造、`syncNow`、first-sync 各阶段都不放开；
  - 期间通过增量/对账新增的新邮件仍会登记进持久化待预取队列（`prefetchQueue`），但不会开始下载；
  - `finishFirstSync()` 在回溯完成、阶段变 `ready` 之后置 `autoPrefetchReady = true` 并 `flushPendingAutoPrefetch()`，
    这些新邮件再按串行队列补预取；
  - 历史已拉取邮件永远不预取；用户主动双击打开/保存附件（按需下载）不受此限制。
- **已有账户正常启动**：没有未完成 `firstSync`，构造时即 ready；后台正文补齐与新邮件预取共享 worker 连接池（worker 0），
  新邮件优先由串行队列保证，但带宽仍是同一个邮箱账号共享，属于预期行为。

### 运维前提（写给用户）

- 公司电脑：电源计划设为「从不睡眠」，关闭窗口时最小化到托盘（MailDesk 继续运行）。
- 设置 → 同步 → 附件：**新邮件自动下载附件 = 开**，**预下载大小上限 = 无上限**。
- 能力边界：这是 IMAP 新邮件预取，不是服务器端代下；MailDesk 没在运行、网络断开或电脑休眠期间收到的邮件只能在恢复后补下。
- 性能预期：300 KB/s 下单附件 100MB ≈ 6 分钟、500MB ≈ 28 分钟；多封邮件按到达顺序串行下载（同一账户共享 worker 连接，避免把会话打满）。

## 1.3 附件管理页 UI/UX × 下载链路审计（2026-12-15 第二轮）

针对附件管理页（截图：全部文件夹视图，含收件箱 / 已发送 / 已删除附件）逐项对照后端链路，结论与处理：

| # | 发现 | 处理 |
| --- | --- | --- |
| U1 | **「打开附件」忽略 `local_path`**：行因 `local_path` 显示已下载，但打开只走缓存，缓存被清后会重新从服务器下载（慢速邮箱代价大） | **已修复**：`saveAttachmentTo / previewAttachment / openAttachment / saveAllAttachments` 统一先查 `localPath`（存在则直接用，其次缓存，最后才联网）；`locateAttachment` 原本就优先 `local_path` |
| U2 | **「删除本地副本」失败被静默吞掉**：`rm` 失败也返回 ok 并清库标记，界面说删了、磁盘还在，下次打开又变回已下载 | **已修复**：`removeAttachmentCache` 返回是否成功；失败时 `deleteAttachment` 返回 `busy: 本地文件正在被占用，无法删除本地副本`，不清库标记；成功后才清状态并广播 `removed`（用户另存文件仍保留、`local_path` 按 PRD 一并清掉的既有契约未变） |
| U3 | **删除本地副本与持久化预取队列冲突**（S1–S4 引入）：队列里等待重试 / 超限跳过 / 等正文的条目之后会再次预取，把刚删的附件下回来 | **已修复**：删除时调用 `suppressPrefetchForAttachment()`，在队列条目上记 `skipAttachmentIds`（同封其他附件照常预取）；`AttachmentDownloader.prefetch` 跳过这些附件 |
| U4 | **附件页刷新只依赖 `sync.onEvent`**：本地清空文件夹、本地永久删邮件、删本地文件夹等不经过引擎 `afterLocalChange` 的路径不发 `messages` 事件，清空回收站后行可能残留 | **已修复**：`emptyLocalFolder`、`deleteMessages`（本地账户分支）、IPC `folders:delete-local` 补发 `emitSync({ type: "messages", accountId: local })`；页面沿用现有防抖 1s 静默刷新 |
| U5 | **本地 / 归档邮件的附件缓存丢失后仍可「下载」**：后端没有服务器副本，点击只会得到误导性的 `network: 拉取附件失败，请先同步这封邮件` | **已修复**：未下载且 `removable === false` 的行状态显示「已丢失」（`text-mac-red`），右键菜单不再给「下载」，仅保留「打开所属邮件」 |
| U6 | **预取等待重试 / 超限跳过在页面不可见**：重启后队列里的失败/跳过条目只显示「未下载」 | **已修复**：`AttachmentListItem.prefetchState`（`retrying / skipped`）由 `listAttachments` 从引擎队列读取；状态列显示「等待重试」「已跳过」（次要墨色）；右键仍可手动「下载」 |
| U7 | **手动下载与自动预取不可区分、自动预取不能取消**；PRD 与实现文案漂移 | **已修复（方案 A）**：见下方进度设计；PRD FR-09 / `attachments-page.md` 同步改为新口径（自动预取仍不可取消，手动下载可 hover 取消 / 右键取消） |
| U8 | 无批量下载 / 多选，历史大附件只能逐个右键下载 | **已完成（2026-12-16）**：附件管理页支持多选 + 批量下载 / 保存到… / 删除本地副本；主进程 `attachment-batch.ts` 的 `createAttachmentBatchRunner(deps)` 会话级串行执行器复用单条链路，运行期间暂停新的自动预取，删除仍由 `deleteAttachment` 再校验唯一副本。见 `docs/attachments-page.md` §2.3 / §4.2 |
| U9 | 回收站 / 已发送附件进入「全部附件」 | **保持现状**：范围是所有启用文件夹，文件夹下拉可筛；清空后靠 U4 刷新 |

### 下载进度设计（方案 A，2026-12-15 定稿）

状态列宽默认 130px（最小约 64px）、行高 32px，所以进度用**不占额外宽度、不增加行高**的组合：

- **进行中**：`[来源图标] + 百分比 + 底部 2px 进度线`
  - 手动下载：`DownloadSimple`（主色）+ 百分比；自动预取：`CloudArrowDown`（主色 70%）+ 百分比；
  - 底部细线：状态列内 `inset-x-2 bottom-0 h-0.5`，轨道 `foreground/10`，已完成段手动 `bg-primary` / 自动 `bg-primary/60`，宽度 = 百分比；选中行轨道 `white/25`、已完成段白色；
  - 百分比封顶 99%，完成后切「已下载」；总量未知时不画线，只显示来源图标 + `Spinner`；
  - 状态列加 `role="progressbar"` 与 `aria-valuenow` / `aria-label`（「手动下载中 / 自动下载中」）。
- **手动下载 hover 取消**：行 hover 时百分比换成 `×` 按钮（`onCancel`，不触发选中），自动预取不提供取消；右键菜单的取消保留。
- **其它状态**：`已下载` 绿字、`失败` 红字、`已丢失` 红字、`等待重试` / `已跳过` / `未下载` 次要墨色；都不引入额外图标列或第二行。

## 2. 发现与修复

### P0（数据丢失 / 不可恢复）

| # | 问题 | 位置 | 修复 |
| --- | --- | --- | --- |
| 1 | LRU 只保护 `archived_at`，不保护本地文件夹里的附件（「复制到本地」生成的邮件 `archived_at` 为 NULL，缓存是唯一副本） | `attachments.ts` prune、`db/messages.ts` `archivedMessageIdSet` | 保护集合改为 `archived_at IS NOT NULL OR folder.local = 1`（`protectedMessageIds`，按 500 分块查询） |
| 2 | 保护集合查询失败时 catch 后当作空集合继续删；大 `IN` 可能撞 SQLite 参数上限 | `attachments.ts` prune | 查询分块；查询失败直接跳过本轮 prune（fail-closed） |
| 3 | prune 不检查 `rm` 是否成功就扣减总量并返回「已删」；`.part` 半截文件也在扫描范围 | `attachments.ts` prune / collectEntries | 只统计真正删除成功的条目；跳过 `.part`；prune 并发去重（同一次运行共享 Promise） |
| 4 | 归档 / 复制到本地只信 DB 的 `cachedAt`，不检查文件存在就删服务器副本或跳过拷贝 | `sync/archive.ts:114`、`sync/engine.ts` 两处 | 去掉 `cachedAt` 跳过，统一走 `cacheAttachment`/`download`（内部用 `cachedFile` 校验并补下） |
| 5 | `setMessageBody` 重建附件行使用新随机 id，丢 `cached_at` / `local_path`、留下孤儿缓存目录；新正文没有附件时不删除旧行 | `db/message-body.ts` `setMessageBody` | 按 `part`（其次文件名）匹配旧行，保留 id / `local_path` / `cached_at`；空附件列表也删除旧行 |
| 6 | 复制到本地时 `copyAttachmentCache` 失败被忽略，新本地邮件附件永远未下载且无服务器副本可重下 | `sync/engine.ts` copyToLocalFolder / copyToServerFolder | 检查返回值；失败时删除新复制的消息行与缓存；copyToLocal 计为失败，copyToServer 仅删本地镜像行（APPEND 已成功） |

### P1（状态 / 一致性）

| # | 问题 | 位置 | 修复 |
| --- | --- | --- | --- |
| 7 | 「删除本地副本」只取消手动下载，正在跑的预取会把缓存写回来 | `attachments-export.ts`、`sync/attachment-service.ts` | `cancelAttachmentDownload(..., { allowPrefetch })`；删除走全来源取消，并在成功写盘前再检查取消标记 |
| 8 | 引擎停止 / 重连时下载任务不发终态，下载管理器里永远停在「下载中」；重试退避 sleep 期间无法取消 | `sync/attachment-download.ts`、`sync/download-tracker.ts` | 任务状态挂在 job 上（`canceled` / `abort` / `announced`）；`cancel()` 在任意阶段生效；引擎 `stop()` 调 `cancelAll()` 发 `canceled` 终态 |
| 9 | 附件页列表先按 DB 标记过滤再懒校验文件，已下载筛选里出现「未下载」行且 `total` 偏大 | `sync/attachment-service.ts` `listAttachments` | 筛选为 `downloaded` / `missing` 时先对带标记的行做一轮文件校验并清理失效标记，再查页；校验 stat/access 并发上限 20 |
| 10 | 删除本地副本 / LRU 清缓存不发事件，其他视图（阅读器 chip）仍显示已下载 / 已保存 | `attachments-export.ts`、`sync/attachment-download.ts`、renderer | `AttachmentStateEvent.status` 增加 `"removed"`；删除与 LRU 清标记时广播；附件页与阅读器清除对应行/进度、忽略旧的 `cachedAt/localPath` |
| 11 | 「保存全部附件」部分失败时阅读器把全部 chip 标为已保存；全部失败与用户取消无法区分 | `attachments-export.ts`、`Reader.tsx` | 返回 `{ saved, failed, savedIds, dir }`；按 id 标记成功/失败；`saved=0 && failed>0` 走失败态 |
| 12 | 0 字节附件能写盘但 `cachedFile` 要求 `size > 0`，永远缓存不成功、反复下载 | `attachments.ts` `cachedFile` | `cachedFile` 只判断文件存在且为普通文件（`.part` 改名保证完整）；下载侧另在 `attachment.size === 0` 时直接 `writeEmptyFile` 落空文件，不依赖服务器 `BODY[part]` 返回（见 `docs/sync.md` §7.1） |
| 13 | 未知大小的图片预览先 `readFile` 再判 8MB，40MB 附件整块进内存 | `attachments-export.ts` `previewAttachment` | 下载完成后先 `stat` 判大小再读 |

### P2（性能 / 文档 / 测试）

- **prune 节流**：下载完成后改为 5s 防抖触发一次（`pruneSoon`），不再每封附件都全树扫描；启动时仍直接跑一次。
- **列表校验并发上限**：`listAttachments` 的文件校验用 20 并发的小工具，不再无上限 `Promise.all`。
- **重试口径**：`ATTACHMENT_RETRIES = 5` 是总尝试次数（首次 + 4 次重试，退避 1/2/4/8s），修正注释与文档措辞。
- **文档**：`docs/attachments-page.md` 删除已下线的账户筛选描述，校验并发改为与实现一致；`docs/sync.md` §7.1 同步本轮规则。
- **测试**：补 `protectedMessageIds`（归档 + 本地文件夹）、`setMessageBody` 保留附件缓存状态、附件页状态筛选等单测。

## 3. 不变量（改附件代码前先看）

- **I1 唯一副本保护**：归档邮件与 `folder.local = 1` 的邮件，其附件缓存绝不被 LRU 删除；保护查询失败时一轮 prune 整体放弃。
- **I2 删服务器副本前，附件必须在磁盘上**：不能用 `cached_at` 代替文件存在性；统一经 `AttachmentDownloader`（`cachedFile` 校验）。
- **I3 本地文件夹里的邮件没有服务器副本**：复制/移动的每一步失败都要回滚新行与新缓存，不能留下「附件已丢失、无法重下」的本地邮件。
- **I4 正文重取不重置附件身份**：`setMessageBody` 保留已匹配附件的 id、`local_path`、`cached_at`；附件列表为空时要清掉旧行。
- **I5 终态事件必达**：每个进入下载管理器的任务最终都会收到 `cached / error / canceled / removed` 之一；引擎停止、重连、删除本地副本都必须能终止并清理。
- **I6 缓存状态变化广播到所有视图**：删除本地副本与 LRU 清理都发 `attachments:state` 的 `removed`，渲染层不能只看打开邮件时的旧 `cachedAt`。
- **I7 筛选与展示同源**：附件页按 `downloaded / missing` 筛选前先完成文件校验并按校验后的标记出页与计数。
- **I8 手动批量优先于自动预取**：批量下载 / 保存期间所有账户暂停启动新的自动预取邮件（`pauseAutoPrefetchForBatch` / `resumeAutoPrefetchAfterBatch`）；批量串行（并发 1），逐项复用现有单条下载 / 保存 / 删除链路，不另写下载逻辑；唯一副本的删除由主进程再次校验。

## 4. 测试计划

- `db/attachments.test.ts`：`protectedMessageIds` 覆盖归档与本地文件夹；`setMessageBody` 保留 id / `local_path` / `cached_at`，无附件时清行。
- 现有 `attachment-tail.test.ts`、`attachment-status.test.ts` 保持通过；`attachment-status` 补 `removed` 分支。
- 手工验收：删除本地副本与预取并发、停止账户同步后的下载中筛选、外部删缓存后的已下载/未下载筛选、
  归档时缓存缺失的邮件被跳过而不是删服务器副本、保存全部部分失败的 chip 状态。

## 变更记录

| 日期 | 内容 |
| --- | --- |
| 2026-12-15 | 初版：附件系统全量审计与修复方案（P0 ×6 / P1 ×7 / P2 若干） |
| 2026-12-16 | 架构整改第 2 期：导出层改为 `createAttachmentExporter(deps)`（下载/取消/路径记录/预取抑制/广播注入）、批量执行器改为 `createAttachmentBatchRunner(deps)`，由 `attachments-runtime.ts` 组装；下载任务表与节流抽到 `sync/download-tracker.ts`，附件查询/下载从 manager 拆到 `sync/attachment-service.ts`；纯文件名/重名工具移到 `attachments-fs.ts` 并补单测 |
| 2026-12-19 | 文档审计：标注历史审计记录与现行不变量；`setMessageBody` 路径更新到 `db/message-body.ts`。 |
| 2026-12-19 | 0 字节附件下载修复：`AttachmentDownloader.run()` 对 `attachment.size === 0` 直接 `writeEmptyFile` 原子落空文件并标 `cached`，不再调 `client.download()`（QQ 企业邮 / 个别 Exchange 网关对空 part 返回 NIL/省略时会无 content 被误判失败）；`attachments-fs.ts` 新增 `writeEmptyFile` 并补单测 |
