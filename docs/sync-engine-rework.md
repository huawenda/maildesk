# MailDesk 同步引擎改造设计

> 状态：历史设计记录（P0–P3 已实施；现行同步实现见 [docs/sync.md](sync.md)）
> 日期：2026-12-13
> 实施状态：P0/P1/P2/P3 已落地——迁移 v18 同步事实、`planPass` + QRESYNC/CONDSTORE、启动浅对账；P3 已加删除守卫、UIDVALIDITY carry（v19）、无 UIDPLUS 的 `pending_move`（v20）与数据库层故障注入（断流 / 事务回滚 / 跨重启恢复），`guard` 事件接界面中性提示。同步状态面板已读取持久化扫描事实（每文件夹模式 / 扫描时刻 / 错误 / modseq / 重建次数、待认领移动、最近 12 轮 `sync_pass`），UIDVALIDITY 重建会记成 `reset` 而不是全量，守卫错误保留到下一次健康对账。已引入 imapkit 协议回放（自动 5 例 + 手动假服务器），覆盖 QRESYNC / UIDVALIDITY / 无 UIDPLUS MOVE / 断线，并借此发现并修复了 pending_move 的「增量先插入导致重复行」问题（插入前认领 + `settlePendingMoves` 兜底）。剩余：`message.sync_epoch` 尚未参与查询、pending 行的二次移动仍有边界限制、真实 provider 矩阵与真实账户浸泡未做（QQ 幽灵 UID、iCloud 假 QRESYNC 等需真机手测）。单测 24 个文件 / 161 例。
> 适用分支：Electron（`main`）
> 现有行为：见 [docs/sync.md](sync.md)
> 产品规格：见 [docs/PRD.md](PRD.md)

本文回答一个问题：**怎样把 MailDesk 的 IMAP 同步从“能跑”做到“专业邮件客户端级别”**。它记录目标架构、状态机规范、数据事实、实施顺序与验收标准；实现落地后，具体行为细节并入 `docs/sync.md`，本文保留决策与设计依据。

---

## 0. 摘要

**决策：留在 Electron，继续用 imapflow，不嵌入第三方同步引擎。**

改造只做三件事：

1. **把同步事实持久化**：UIDVALIDITY、UIDNEXT、HIGHESTMODSEQ、待推送标志、扫描快照全部落 SQLite，进程随时被杀都能续跑。
2. **把同步逻辑状态机化**：抽出纯函数 `planPass()`，输入“本地事实 + 服务端观察”，输出“下一组命令 + 新事实”，可用 vitest 直接测。
3. **QRESYNC 优先、逐级回退**：有 QRESYNC 走 modseq 增量；只有 CONDSTORE 走 `CHANGEDSINCE` + UID 集合；都没有才全量扫描，并加删除守卫。

**不同时做进程拆分。** 把同步挪进 `utilityProcess` 是 Phase 4 的可选项，只有指标触发时才做；它和状态机改造必须分开发布，否则出问题无法定位。

**不采用**：Mailspring-Sync（GPLv3、C++ 构建、数据模型不兼容）、neverest sidecar（它是 CLI + 自己的 pimdir 库）、Delta Chat core（聊天模型）、mbsync（Maildir + Cygwin）、EmailEngine（商业授权）。理由见 §1.4。

---

## 1. 背景

### 1.1 现状

当前同步层约 5,400 行 TypeScript，核心文件：

| 文件 | 职责 |
| --- | --- |
| `src/main/sync/engine.ts` | 连接、队列、增量、正文、回溯、对账、本地操作 |
| `src/main/sync/bodies.ts` | 正文链，多连接并行 |
| `src/main/sync/reconcile.ts` | UID/FLAGS 全量比对、Message-ID 认领移动 |
| `src/main/sync/attachment-download.ts` | 附件流式下载、缓存、取消 |
| `src/main/db/messages.ts` | upsert、正文写入、搜索 |
| `src/main/db/folders.ts` | 文件夹、游标、可见性 |

它已经解决了大量真实问题：QQ 幽灵 UID、无 UIDPLUS 的 MOVE、多 UID EXPUNGE 漏删、网关掐流、内嵌图、断流重试、本地账户与归档。这些不能丢。

### 1.2 真正的问题

不是“IMAP 协议不会写”，而是**同步状态没有成为一等公民**：

- `lastReconcileStatus` 只在内存（`engine.ts`），重启后首轮必然是深度扫描；`docs/sync.md` §19 已把它列为“未做 1”。
- `pendingFlags` 是内存 `Map`，进程退出即丢；已读回写没有持久化队列。
- 增量只靠 `last_synced_uid` 连续水位，没有 `HIGHESTMODSEQ`；服务端的“删除、改标志”只能靠每 3/15 分钟枚举 `1:*` 发现。
- UIDVALIDITY 变化直接 `clearFolderMessages` 再重拉：正文、已读、附件缓存全部丢失，只靠重新下载补。
- 所有任务（bootstrap、轮询、对账、点开正文）共用一条 Promise 串行链；正文/附件虽走独立连接，但仍与 UI 同在主进程事件循环。
- 同一套逻辑维护了 Electron（TS）和 Tauri（Rust）两份实现，两边都在漂移。

### 1.3 为什么“换引擎”不是答案

第三方引擎只提供 **“IMAP mailbox ↔ 它自己的 store”**。MailDesk 的本地账户、归档、跨账户移动、附件缓存、EML 重建、摘要修复、UI 事件，都不在任何引擎里。嵌入意味着：

- 换掉 `db/` 的 schema 与全部查询；
- 换掉 `ipc/` 与 `manager.ts` 的契约；
- 再写一层镜像适配，把它的 item 翻译成 MailDesk 的 message/folder；
- 接受它的进程模型、构建链和许可证。

这不是“替换 5,400 行”，是“换数据层 + 写适配层 + 保留原功能”，总工作量更大，风险更高。

### 1.4 候选引擎结论（决策记录）

| 候选 | 结论 | 原因 |
| --- | --- | --- |
| Foundry376/Mailspring-Sync | 不采用 | 唯一完整的桌面邮件同步引擎，但 GPLv3 传染、C++11 + MailCore2/libetpan + VS 工程、只拉近 3 个月正文、深度耦合 Mailspring 的 thread/identity/metadata |
| pimalaya/neverest | 不采用（sidecar） | MIT/Apache、Rust、活跃，但它是 **CLI**，同步进自己的 pimdir store；不是可链接的库。sidecar 会引入进程协议与第二套数据模型 |
| chatmail/core（Delta Chat） | 不采用 | MPL-2.0、工程成熟、JSON-RPC 客户端好用，但它是聊天模型：只管 INBOX + DeltaChat 文件夹，需要 SMTP，不具备邮件客户端的文件夹/标签/附件语义 |
| isync/mbsync | 只作参考 | C CLI、IMAP↔Maildir、Windows 依赖 Cygwin/MSYS2。但它的持久化事实模型与迁移规则是事实标准，值得照抄 |
| OfflineIMAP | 不采用 | Python、Maildir、Windows 支持差 |
| imapflow / MailKit / go-imap | 保留 imapflow | 都是客户端库，不含同步算法。imapflow 已支持 CONDSTORE/QRESYNC/IDLE/流式/UIDPLUS/MOVE，是 Node 侧最成熟的选择 |
| EmailEngine | 不采用 | 商业 source-available，需要 Redis 与付费授权 |

---

## 2. 目标与非目标

### 2.1 目标（可验收）

1. **正确性**：任何一次同步中断、重连、UIDVALIDITY 变化，都不产生重复行、不丢已读状态、不因半截列表误删邮件。
2. **增量性**：支持 QRESYNC 的服务器上，一次增量 = 一次带参数的 SELECT + 一次 `CHANGEDSINCE` FETCH，不做 `1:*` 全量扫描。
3. **可恢复**：进程在任意阶段被 kill，下一次启动从持久化事实继续；不重新下载已有正文。
4. **可测试**：同步决策是纯函数，不依赖 Electron、网络、SQLite；表驱动单测覆盖所有迁移。
5. **可观测**：每一轮同步留下结构化摘要（模式、耗时、新增/变化/删除数、重试、QRESYNC 命中），面板可读。
6. **稳定性**：72 小时浸泡、多账户、弱网、公司网关掐流下无未处理异常、无重连风暴、无内存持续增长。

### 2.2 非目标

- 不做发信、SMTP、Exchange/EWS/Graph。
- 不做移动端、多语言、插件系统。
- 不追求 Gmail 标签语义的完整实现；现有文件夹模型不变。
- 不在本次改造中替换 UI、IPC 契约或本地账户/归档行为。
- 不为了“架构好看”做进程拆分；只有指标触发才做。

---

## 3. 设计原则与不变量

### 3.1 原则

1. **服务器是邮件的真相，本地库是缓存 + 用户状态。**
   正文、头部可以重下；已读、星标、归档、本地文件夹、附件缓存路径不能丢。
2. **事实必须持久化。** 任何“下次要接着做”的信息都必须在 SQLite 里，不能在内存。
3. **崩溃即安全（crash-only）。** 不依赖优雅退出；每批写入是事务；事实与数据在同一事务提交。
4. **宁可不删，不可误删。** 服务端列表不完整、UID 体系变化、返回空列表时，默认不动本地数据。
5. **每个账户一个写者。** 网络可以并行，数据库写入按账户串行；事务内不做 I/O。
6. **协议能力决定路径。** QRESYNC → CONDSTORE → 全量，逐级回退，能力按会话缓存。
7. **纯决策，脏执行。** `planPass()` 只算“做什么”；执行器负责连接、重试、事务、事件。
8. **一次只改一件事。** 状态机、进程拆分、provider 适配分批发布，每批可回滚。

### 3.2 不变量（实现时必须成立）

| 编号 | 不变量 |
| --- | --- |
| I1 | `last_synced_uid` 永远不会超过“头部已提交”的 UID；游标推进与批次写入在同一事务。 |
| I2 | 删除本地行必须满足其一：服务端明确 `VANISHED`，或完整扫描 + 删除守卫通过。 |
| I3 | UIDVALIDITY 变化时，先保留可认领的本地状态，再清理；不允许“先清空再祈祷重下”。 |
| I4 | 头部同步永远不覆盖已有正文；正文写入只补空值。 |
| I5 | 所有多行写入在单个事务内；事务内不做网络、文件、定时器操作。 |
| I6 | 同一账户同一时刻只有一个写事务；同一连接只有一个 mailbox lock。 |
| I7 | 待推送的已读/星标在进程重启后仍然存在。 |
| I8 | 标志冲突以服务器为准，除非本地操作明确未同步且带 `UNCHANGEDSINCE` 成功。 |
| I9 | 已归档行（`archived_at` 非空、服务器无 UID）不参与对账、不推送、不被删除守卫波及。 |
| I10 | 任何“服务端列表为空 / 缺少超过一半”的观察，默认视为可疑，不触发删除。 |
| I11 | 归档只有在服务器删除明确成功（或明确“已不存在”）后才写 `archived_at` 并搬本地；返回不确定一律按失败处理，服务器副本保留。 |
| I12 | 归档不推进任何同步事实（`last_synced_uid` / `highest_modseq` / `sync_epoch` / `server_snapshot`）；只改 `message` 的归属与 `archived_at`，再重算计数。 |
| I13 | 用户发起的批量永久删除（清空文件夹 / 永久删除）必须逐 UID 确认服务器删除结果；只有确认已消失的 UID 才能删本地行，不能把 `messageDelete` 的 `false` 当成功。 |
| I14 | 长任务（归档、批量删除、占用统计）不得在同步调用里长时间占住主线程：数据库写入分批 + 让出事件循环，单次同步 SQL 控制在几十毫秒级；网络操作逐批 await。 |

---

## 4. 目标架构

### 4.1 分层

```
┌──────────────────────────────────────────────────────────┐
│ L4 领域层  local accounts / archive / move / copy / cache │  保留现有
├──────────────────────────────────────────────────────────┤
│ L3 执行器  connection / scheduler / pools / events / tx    │  现有 engine 重组
├──────────────────────────────────────────────────────────┤
│ L2 状态机  facts + planPass() + guards + transitions       │  新增（纯函数）
├──────────────────────────────────────────────────────────┤
│ L1 协议    imapflow（QRESYNC / CONDSTORE / IDLE / UIDPLUS）│  保留
├──────────────────────────────────────────────────────────┤
│ L0 存储    node:sqlite（WAL）+ 同步事实表                  │  新增列/表
└──────────────────────────────────────────────────────────┘
```

### 4.2 运行时边界

**本次改造保持在主进程内。** 理由：状态机与持久化本身已经能解决 80% 的问题；进程拆分同时改 IPC、DB 访问路径和生命周期，失败时无法判断是状态机还是进程边界的问题。

Phase 4 的候选形态（仅当指标触发）：

```
renderer ── window.mail ── main（窗口/托盘/IPC 代理）
                              │ MessagePort
                        sync host（utilityProcess）
                          ├─ AccountSupervisor × N
                          ├─ 连接池（前台 IDLE / 后台扫描 / 正文 / 附件）
                          ├─ Store（node:sqlite，WAL）
                          └─ EventBus → main → renderer
```

触发条件（任一）：

- 同步期间主进程事件循环 p95 延迟 > 50ms，且已排除正文解析以外的原因；
- 单次同步崩溃导致窗口不可用的情况每月 ≥ 1 次；
- 账户数 ≥ 5 且并发正文/附件导致 UI 明显卡顿。

### 4.3 模块职责

| 模块 | 职责 | 变化 |
| --- | --- | --- |
| `sync/facts.ts` | 读写 `FolderFacts`、`pending_flag`、`sync_pass` | 新增 |
| `sync/plan.ts` | 纯函数 `planPass()`、删除守卫、能力选择 | 新增 |
| `sync/executor.ts` | 执行命令、事务、重试、事件 | 从 `engine.ts` 抽出 |
| `sync/qresync.ts` | 收集 SELECT 期间的 VANISHED/FETCH 观察 | 新增 |
| `sync/engine.ts` | 账户生命周期、定时器、连接、把执行器串起来 | 变薄 |
| `sync/reconcile.ts` | 全量回退与安全网，不再承担日常增量 | 降级为 fallback |
| `sync/bodies.ts` / `attachment-download.ts` | 不变 | 保持 |
| `db/folders.ts` / `db/messages.ts` | 事实列、epoch、claim 查询 | 扩展 |

---

## 5. 持久化事实模型

### 5.1 事实清单

**账户级**

| 事实 | 位置 | 说明 |
| --- | --- | --- |
| 服务器能力 | `account` 或 `folder` 的 `caps_json` | QRESYNC/CONDSTORE/UIDPLUS/MOVE/IDLE，登录后缓存 |
| 上次完整扫描 | `folder.last_full_scan_at` | 安全网调度用 |
| 上次错误 | `folder.last_error` | 面板与退避判断 |

**文件夹级（每箱）**

| 事实 | 列 | 说明 |
| --- | --- | --- |
| UID 体系 | `uid_validity` | 变化即 epoch +1 |
| 服务端下一个 UID | `uid_next` | 新邮件上界 |
| 最高 modseq | `highest_modseq`（TEXT） | QRESYNC 游标；用十进制字符串避免 BigInt 绑定问题 |
| 增量水位 | `last_synced_uid` | 已提交的最高 UID |
| 回溯游标 | `backfill_uid` | 保持现有语义 |
| 同步纪元 | `sync_epoch` | UIDVALIDITY 重建时递增 |
| 扫描快照 | `server_snapshot`（JSON） | 上次 STATUS/SELECT 的 messages/unseen/uidnext/modseq |
| 扫描类型/时间 | `last_scan_kind` / `last_scan_at` | 观测与调度 |

**邮件级**

| 事实 | 列 | 说明 |
| --- | --- | --- |
| 服务端 UID | `uid` | 只在当前 epoch 有意义 |
| modseq | `modseq`（TEXT） | 推送标志时做 `UNCHANGEDSINCE` 基准 |
| epoch | `sync_epoch` | 与文件夹对齐 |
| 标志 | `flags_json` / `is_read` / `is_flagged` | 现有 |

**待推送操作**

`pending_flag` 表：`account_id, folder_id, uid, seen, base_modseq, created_at, attempts, last_error`。替代内存 `Map`。

### 5.2 DDL（迁移 v18 起，只追加）

```sql
ALTER TABLE folder ADD COLUMN highest_modseq TEXT;
ALTER TABLE folder ADD COLUMN sync_epoch INTEGER NOT NULL DEFAULT 0;
ALTER TABLE folder ADD COLUMN last_scan_kind TEXT;
ALTER TABLE folder ADD COLUMN last_scan_at INTEGER;
ALTER TABLE folder ADD COLUMN last_full_scan_at INTEGER;
ALTER TABLE folder ADD COLUMN server_snapshot TEXT;
ALTER TABLE folder ADD COLUMN caps_json TEXT;
ALTER TABLE folder ADD COLUMN last_error TEXT;

ALTER TABLE message ADD COLUMN modseq TEXT;
ALTER TABLE message ADD COLUMN sync_epoch INTEGER NOT NULL DEFAULT 0;

CREATE INDEX idx_message_epoch ON message(folder_id, sync_epoch);
CREATE INDEX idx_message_claim ON message(folder_id, message_id);

CREATE TABLE pending_flag (
  account_id TEXT NOT NULL,
  folder_id TEXT NOT NULL REFERENCES folder(id) ON DELETE CASCADE,
  uid INTEGER NOT NULL,
  seen INTEGER NOT NULL,
  base_modseq TEXT,
  created_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  PRIMARY KEY (folder_id, uid)
);
CREATE INDEX idx_pending_flag_account ON pending_flag(account_id);

CREATE TABLE sync_pass (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL,
  folder_id TEXT NOT NULL,
  kind TEXT NOT NULL,          -- bootstrap | delta | reconcile | backfill
  mode TEXT NOT NULL,          -- qresync | condstore | full | reset | noop
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  result TEXT,                 -- JSON：new/changed/vanished/retried/error
  error TEXT
);
CREATE INDEX idx_sync_pass_account ON sync_pass(account_id, started_at DESC);
CREATE INDEX idx_sync_pass_account ON sync_pass(account_id, started_at DESC);
```

**为什么 modseq 存 TEXT**：IMAP modseq 是 63 位无符号数，超出 JS `Number` 的安全整数范围；`node:sqlite` 对 BigInt 绑定有兼容坑（项目已踩过 `uidValidity` 的同类问题）。统一以十进制字符串存取，比较在 JS 里用 `BigInt`。

### 5.3 事实的生命周期

- **登录成功**：写 `caps_json`。
- **每次 SELECT 成功**：更新 `uid_validity`、`uid_next`、`highest_modseq`、`server_snapshot`。
- **每批头部提交**：游标与批次同事务推进。
- **每轮结束**：写 `sync_pass` 摘要，更新 `last_scan_kind/at`。
- **UIDVALIDITY 变化**：`sync_epoch += 1`，旧事实归档到 `sync_pass.result`，新事实清空后重建。
- **账户删除**：级联清理，含 `pending_flag`、`sync_pass`。

### 5.4 写事务与并发

- `PRAGMA journal_mode = WAL`、`synchronous = NORMAL`、`busy_timeout = 5000`（现状已开）。
- 一个进程一个 `DatabaseSync` 连接；Node 单线程 + 同步事务，本身不会交错。
- **事务内只做 SQL**。正文/附件内容先算好，再进事务；大批正文按 `BODY_CHUNK` 分批。
- **单事务行数上限 200**，避免长事务阻塞事件循环；正文写入单独分批，不跟游标事务混在一起。
- 多账户并行时，SQLite 仍是单写者；事务保持短小，失败按账户隔离。

---

## 6. 状态机

### 6.1 形态

采用**“每趟（pass）一个纯规划器”**，不做协程式全状态机。理由：现有引擎已有成熟的连接、重试、事务骨架，全量协程化风险过高；`planPass()` 已经能把“决策”从“执行”里剥出来，得到同样的可测试性。

```ts
type Trigger = "bootstrap" | "idle" | "poll" | "manual" | "reconcile" | "backfill"

interface PassInput {
  facts: FolderFacts
  caps: ServerCaps
  local: LocalSummary          // 本地行数、最大 UID、待推送数、epoch
  trigger: Trigger
  now: number
}

type Mode = "noop" | "delta-qresync" | "delta-condstore" | "full-scan" | "reset"

interface PassPlan {
  mode: Mode
  commands: Command[]
  guard: { maxDeletes: number | null }
}

function planPass(input: PassInput): PassPlan
```

执行器：

```
for attempt in 1..3:
  facts = loadFacts()
  plan  = planPass(facts, caps, local, trigger)
  try:
    obs = execute(plan)          // 网络
    commit(plan, obs)            // 单事务：数据 + 事实
    return
  catch transient:
    backoff(attempt); continue
  catch permanent:
    markError(plan, error); return
```

### 6.2 状态与迁移

| 条件 | 模式 | 命令序列 | 结束事实 |
| --- | --- | --- | --- |
| `trigger = manual` 且距上次完整扫描 > 12h | `full-scan` | SELECT → FETCH 1:* (UID FLAGS) 分块 → 守卫 → 推送标志 → 拉新头 | modseq、uid_next、快照 |
| `uid_validity` 与本地不一致 | `reset` | 建 carry → 清 epoch 行 → SELECT → 分窗拉头 → Message-ID 认领 → 守卫清理 | 新 epoch 事实 |
| 有 QRESYNC 且 `highest_modseq` 非空 | `delta-qresync` | SELECT(QRESYNC) → 收集 VANISHED/FETCH → 推送待发标志 → 拉新头 | 新 modseq |
| 有 CONDSTORE | `delta-condstore` | SELECT → FETCH (CHANGEDSINCE) → UID 集合差 → 推送 → 拉新头 | 新 modseq |
| 都没有 | `full-scan` | 同第一行 | 新快照 |
| `uid_next` 未变、无待推送、无 IDLE 事件 | `noop` | STATUS（按节流） | 快照时间 |

### 6.3 QRESYNC 路径

imapflow 已支持：

```ts
const client = new ImapFlow({ ...opts, qresync: true })

// SELECT 期间，服务端用 untagged VANISHED / FETCH 返回增量；
// imapflow 把它们转成 expunge（vanished: true）与 flags 事件。
const mb = await client.mailboxOpen(path, {
  changedSince: facts.highestModseq ? BigInt(facts.highestModseq) : undefined,
  uidValidity: facts.uidValidity ?? undefined
})
```

执行顺序：

1. SELECT 前注册 `expunge`、`flags` 监听，把观察收进本趟缓冲区。
2. SELECT 返回 `uidValidity` / `highestModseq` / `exists`。
   - `uidValidity` 不一致 → 放弃本趟增量，转 `reset`。
   - `highestModseq` 缺失或 `noModseq` → 转 CONDSTORE/full。
3. 应用观察：
   - `vanished`（含 `earlier`）→ 收集待删 UID；
   - `flags` 变化 → 更新本地标志与 modseq。
4. 推送 `pending_flag`（带 `UNCHANGEDSINCE base_modseq`）。返回 `MODIFIED` 的 UID 以服务器为准，丢弃本地待推送项。
5. 拉新头部：`last_synced_uid + 1 .. uid_next - 1`，按 500 封 / 4MB 预算分窗。
6. 删除守卫通过后，在同一事务里应用删除、更新事实。

### 6.4 CONDSTORE 路径

无 QRESYNC 但支持 CONDSTORE 时：

1. SELECT，拿 `highestModseq`。
2. `FETCH 1:* (UID FLAGS) (CHANGEDSINCE <modseq>)`：只拿变化的标志。
3. 删除无法由 CHANGEDSINCE 直接得到：用 `UID SEARCH ALL` 或分块 `FETCH (UID)` 取当前 UID 集合，与本地做差。
4. 走删除守卫后应用。

### 6.5 全量回退

服务器既无 QRESYNC 也无 CONDSTORE（部分 QQ/自建服务器）：

1. `FETCH 1:* (UID FLAGS)` 按 5,000 UID 分块，只取 UID+FLAGS，不取头部。
2. 与本地集合比对，得到 added / vanished / flags。
3. 删除前必须过守卫（§6.7）。
4. 新 UID 的头部按增量窗口拉取。

这条路保留今天的正确性，但不再是日常路径；只在能力缺失或安全网轮次使用。

### 6.6 UIDVALIDITY 重建

目标：**不丢正文、已读、星标、附件缓存。**

实现（P3，迁移 v19）：

1. 开新 epoch：`sync_epoch += 1`，清空 `highest_modseq`、`server_snapshot`、`backfill_uid`。
2. `resetFolderAfterUidValidity` 在删除事务里先把非归档邮件复制到 `message_carry`
   （旧 id、RFC Message-ID、已读/星标、正文、摘要）与 `attachment_carry`（附件元数据副本）。
   - 正文一起搬：UIDVALIDITY 重置是低频事件，宁可临时多占一份，也不重下正文、不丢附件缓存。
3. 删除非归档的 `message` 行（附件随外键级联；附件缓存文件不删，路径第一段是旧 `message.id`）。
4. 按首屏窗口拉头部，逐批插入新行。
5. `saveIncomingWithCarry` 每批按 `rfc_message_id` 认领：
   - 唯一命中 → 用旧 `message.id` 插入新行，恢复正文/已读/星标与附件行（附件 id 与 `cached_at` 不变，缓存路径对得上）；
   - 无命中（含没有 Message-ID 的邮件）→ 按新邮件处理，正文重新下载。
6. 认领后删除对应 carry 行；回溯到底时清掉剩余 carry，30 天兜底清理长期未回溯的文件夹。
7. 不做 `(subject, from, sent_at, size)` 指纹认领：无法唯一命中时不猜，避免把两封不同邮件合并。

> 长期方案：引入 `message_location(message_id, folder_id, uid, epoch)`，把邮件身份与 UID 位置彻底解耦；届时重置只重写映射，连 carry 都不需要。

### 6.7 删除守卫

```
known = 当前 epoch 本地存活 UID（排除 archived、pending）
server = 服务端本次观察到的 UID 集合
missing = known - server

if server.size === 0 && known.size >= 20:     拒绝，记 guard-empty
if missing.size > known.size / 2 && known.size >= 20:  拒绝，记 guard-mass
if 本次观察被标记为不完整（FETCH 错误、超时、分块失败）: 拒绝
else: 删除 missing
```

被拒绝时：

- 不删任何行；
- 写 `folder.last_error = "guard:empty" | "guard:mass" | "guard:incomplete"`；
- 发 `guard` 事件（界面中性提示「已阻止一次批量删除」），**不**把整个账户置为 error；
- 下一轮深度扫描再判断。当前实现对「扫描不完整」直接中止整轮对账；能走到守卫说明 FETCH 已完整结束。

### 6.8 标志冲突

- 本地 `markRead` 先写 `pending_flag`（持久化），再乐观更新本地行。
- 推送时 `STORE <uid> (UNCHANGEDSINCE <base_modseq>) +FLAGS (\Seen)`。
- 成功 → 删 `pending_flag`，用响应里的新 modseq 更新行。
- `MODIFIED` → 服务器已变，读回该 UID 的标志，覆盖本地，删 `pending_flag`，记 `flag-conflict`。
- 没有 modseq 的服务器 → 直接 `STORE`，以服务器返回为准。

### 6.9 移动与复制

- 有 UIDPLUS：用 `COPYUID`/`APPENDUID` 原地改行，避免对账。
- 无 UIDPLUS（QQ）：写 `pending_move`（迁移 v20，独立表），本地行先搬到目标（负数合成 UID），正文/附件/已读保留；对账在目标按 RFC Message-ID 回填真实 UID，源箱仍能看到则搬回（移动失败）。
  - 限制：pending 期间不允许二次移动/移动进本地账户；永久删除只清本地与 pending，服务器副本可能残留到下一轮同步再出现；无 Message-ID 的邮件退回旧路径（删本地、目标重拉）。
- 跨账户/本地账户路径保持现有 `moveToLocalFolder` / `moveToServerFolder` / `eml.ts`，不进入本次状态机。

---

## 7. 调度与并发

### 7.1 每账户串行执行器

- 保留 `schedule()` 的串行语义：bootstrap、手动同步、IDLE 增量、轮询、对账、标志推送共用一条链。
- 链上任务只做“规划 + 网络 + 短事务”；正文/附件不进链。
- 队列长度、当前任务、下次定时写入 `AccountSyncSnapshot`，面板可见。

### 7.2 前台与后台

- **前台连接**：IDLE 收件箱，处理 `exists` 触发的增量与用户操作。
- **后台连接**：定时增量、完整扫描、回溯；不参与 IDLE。
- 同一账户同一时刻只允许一个 mailbox lock；后台扫描遇到前台占用时让路，反之亦然。

### 7.3 正文与附件池

保持现状，明确上限：

| 池 | 默认 | 上限 | 说明 |
| --- | --- | --- | --- |
| 正文 worker | `bodyConcurrency`（5） | 6 | 主连接算 1，其余懒连 |
| 附件窗口 | 2MB | 8MB | 公司网关按响应时长掐流 |
| 正文 FETCH 预算 | 32MB | — | 图片编码 + 文本 |
| 单附件上限 | 40MB | — | 服务器限制 |

### 7.4 定时器与退避

| 定时器 | 现状 | 改造后 |
| --- | --- | --- |
| IDLE | 收件箱 | 保持；QRESYNC 下事件直接带 UID |
| 轮询 | 60s 全启用文件夹 | 保持，作为 QQ 兜底；QRESYNC 服务器可放宽到 5min |
| 对账 | 3min / 15min 深度 | QRESYNC 下改为事件驱动；保留 12h 安全网完整扫描 |
| 重连 | 2s→60s 指数退避 | 保持，加 ±20% 抖动，避免多账户同步重连 |
| 健康检查 | 30s `client.usable` | 保持 |

### 7.5 连接健康

- 半开 socket 不会触发 `close`；30s 检查 + 操作前检查。
- 每次操作前确认 `client.usable`，不可用则丢弃并重连，不拿死连接连续失败。
- 重连成功后不重跑 bootstrap 全量，只重跑未完成 pass；事实让续跑自然发生。

---

## 8. 错误模型

| 类别 | 例子 | 处理 |
| --- | --- | --- |
| 认证 | 密码/授权码错误 | 永久；置 `auth`，停止重试，提示用户 |
| TLS | 证书、握手 | 永久（除非用户切换跳过校验）；置 `tls` |
| 网络 | 超时、拒绝、断流 | 瞬时；就地重试 3 次（1s/2s/4s），再账户级退避 |
| 协议 | 意外响应、能力不符 | 降级路径；记 `protocol`，不无限重试 |
| 服务器怪癖 | QQ 幽灵 UID、STATUS 解析失败 | 已知坑；按 provider 规则跳过/改用 SELECT |
| 存储 | SQLite busy、磁盘满 | 退避 + 错误可见；不推进事实 |
| 守卫 | 大量缺失、空列表 | 不删；记 `guard:*`；下轮完整扫描 |
| 永久拒绝 | `NO [CANNOT]`、`TOOBIG` | 记录并跳过该邮件/操作，不阻塞整个文件夹 |

规则：

- 逐文件夹隔离；单箱失败不影响其他箱。
- 瞬时错误不改变事实；失败的事务整体回滚。
- 永久错误写 `folder.last_error` 与 `sync_pass`，UI 可见但不弹窗轰炸。
- 重试有上限（就地 3 次、账户级不限次但退避到 60s），避免风暴。

---

## 9. 正文、附件与 MIME

保持现有策略，只明确边界：

- 正文只补空值，永不覆盖；`body_text ≤ 512KB`，`body_html ≤ 24MB`。
- 内嵌图：单张编码 ≤ 10MB，整封 ≤ 16MB；`cid:` 转 `data:`；失败记 part/原因。
- 附件只存元数据 + 缓存文件，二进制不入库；`.part` 写入后 `rename`。
- 附件下载 `chunkSize` 2MB，失败对半缩小；60s 无字节判 stalled；整段重试 5 次。
- 正文链与附件链不进入同步串行队列；新邮件自动预取只走 worker 连接。
- 所有上限来自设置或常量，不散落在调用点。

---

## 10. 与现有功能的关系

| 功能 | 影响 | 约束 |
| --- | --- | --- |
| 本地账户 / 本地文件夹 | 无 | `kind='local'` 不进入引擎 |
| 本地归档 | 无（详见 §10.1） | `archived_at` 行不参与对账/删除守卫；引擎负责排队、定时、失败语义与 IDLE 收尾 |
| 跨账户移动 / 复制 | 无 | 继续走 `manager` 四路分支 |
| 附件缓存 | 保留 | UIDVALIDITY 重建时按 RFC Message-ID 保住缓存 |
| 搜索 / 摘要 / 未读 | 无 | 事实列不改变查询语义 |
| 托盘 / Toast | 无 | `messages.added > 0` 语义不变 |
| 同步状态面板 | 扩展 | 已增加模式、modseq、守卫拒绝（`last_error`）、待推送数、待认领移动与最近扫描记录；更细的耗时分解仍看日志 |

---

### 10.1 归档（自动存档）与同步引擎的边界

自动存档不是对话框里的旁路任务，它是引擎的 L4 领域操作：由账户串行队列执行、由引擎定时器触发、受同一条主连接与 mailbox lock 约束，必须和同步状态机共享失败语义与事实。§10 只保证“归档行不被新引擎弄坏”，本节定义生命周期与契约（2026-12-14 审计后补）。

#### 生命周期与触发

| 触发 | 入口 | 约束 |
| --- | --- | --- |
| 手动 | `archive:run` → `engine.archiveNow()` → `schedule()` | 与 sync / reconcile / backfill 串行；UI 的 `archive:progress` 只反映执行进度 |
| 自动 | `startArchiveTimer`（bootstrap 收尾、`syncNow` 收尾、首次同步 ready 时启动）每 6h 检查 | 规则启用、`autoPrefetchReady`、连接可用、`lastRunAt` 距今 ≥ 1h、当前没有归档在跑 |
| 重连补跑 | `bootstrap` / `syncNow` / 健康重连成功后各调一次 `maybeArchiveOnTimer()` | 只读规则 + 间隔判断，不额外触网；避免断网/睡眠正好错过 6h tick 后要再等 6h |

- 引擎内用 `archiving` 布尔互斥：运行中的 `archiveNow()` 返回**同一个 Promise**，定时器在运行中直接跳过，不允许两轮候选重叠。
- 首次同步暂停 / 引擎 `stopped` 时，手动归档**直接拒绝**并提示「账户未连接或首次同步已暂停」，不得排进死引擎的队列。
- 自动归档没有独立连接：复用主连接，逐封拿 `mailbox lock`。

#### 候选与范围

- 候选必须 `f.enabled = 1`（隐藏/不同步的文件夹不归档），范围仍按规则：`role='inbox'` 或 `role IS NULL`（「全部」= 收件箱 + 自建文件夹）。
- 排除未读、星标、`archived_at` 非空、无 `sent_at`、`uid < 1` 的行。
- 预览与执行共用同一段 `archiveWhere`，加 `enabled` 后两边一致；每轮按 `batchSize`（10–500）截断，最旧优先。

#### 删除服务器副本的契约

1. `imapflow.messageDelete()` 失败时 **返回 `false`，不抛异常**（`dist/cjs/commands/expunge.js`：STORE 失败直接返回，EXPUNGE 失败 catch 后返回）。执行器必须检查返回值：`false` 视为该封失败 → `failed += 1`，**不写 `archived_at`、不搬本地**，服务器副本保留（I11）。
2. 服务器明确“已不存在”（`not found` / `no such message` 等）视为成功：本地缓存已齐全，可以直接归档。
3. **UIDPLUS（方案 D，2026-12-14 定）**：有 `UIDPLUS` 时 imapflow 发 `UID EXPUNGE <uid>`，只删目标。没有时退化为普通 `EXPUNGE`，会清掉该文件夹里**所有** `\Deleted`——所以删除前先 `SEARCH DELETED`（只读）：
   - 返回失败/拿不到 → 不删，整封失败；
   - 有待删除 UID 且**不全是目标这一封** → 不删，整封失败（日志说明原因，下一轮重试）；
   - 只有目标或没有 → 才执行 `messageDelete`，此时 `EXPUNGE` 只会清掉目标。
   检查与 EXPUNGE 之间仍有极小竞态（别的客户端恰好在这个瞬间标记删除），但没有 UIDPLUS 时无法彻底消除。
4. 删除失败后不重试同一封：本轮跳过，下一轮重新成为候选（附件/正文已在本地，重试成本主要是网络删除）。

#### 队列、IDLE 与计数

- 归档占账户串行队列：一轮 ≤ `batchSize` 封，逐封 `await`，主进程事件循环不被占住；但该账户的新信同步/对账会排在这一轮之后。可接受，但应在日志中记录轮次耗时。
- **归档结束必须 `await this.openInboxForIdle()`**：范围选「全部」时最后处理的自建箱会成为当前选中箱，不切回 INBOX 会让 IDLE 挂错文件夹，新信只能等 60s 轮询。`moveToLocalFolder` 同样在结束时恢复 INBOX。
- 归档成功后清掉该 `(源 folder, uid)` 的内存 `pendingFlags` 与持久化 `pending_flag`，避免后续 `flushFlags` 对已 expunge 的 UID 空推。
- 归档结束重算受影响文件夹的 `total/unread`（源文件夹 + 本地目标），并发 `archive` 事件；**不**改写 `server_snapshot`、游标或 modseq（I12），让下一轮 STATUS/对账自然收敛。
- 归档进行中不改 `SyncState`（避免与收信状态打架），面板可增加独立的 `archiving` 指标。

#### 事件与可观测性

- 每封进度经 `onProgress` → `emitArchiveProgress` → `archive:progress` 只发窗口，不进同步事件时间线。
- 完成发 `archive { accountId, archived, skipped, failed }`；事件时间线必须有对应文案（不能留空白行）。
- 每轮写一条 `sync_pass(kind='archive', folder_id='', mode='full', result={archived, skipped, failed, durationMs})`：只用于诊断，不参与「最近扫描模式」的文件夹行。
- 日志前缀保持 `[archive]`，轮次结束记录 candidates / archived / skipped / failed / elapsedMs。

#### 实施状态（2026-12-14）

- 已实施：候选 `enabled` 过滤、`messageDelete` 返回值校验、**无 UIDPLUS 的待删除预检（方案 D）**、`archiving` 互斥、重连补跑、归档结束切回 INBOX、`pending_flag` 清理、`sync_pass(kind='archive')`、事件时间线归档文案、面板「归档中」。
- 未实施：归档轮次主动让出同步队列（只记录了影响，没有改调度）。

#### 测试要求

- 单测：`messageDelete` 返回 false → `failed` 且不写 `archived_at`；`folder.enabled=0` 的邮件不进候选；`archiving` 互斥（重复调用返回同一 Promise）；归档后 `pending_flag` 清理；`sync_pass` 写入。
- imapkit：无 UIDPLUS 服务器的 `EXPUNGE` 行为契约；归档结束后重新 SELECT INBOX 的行为（手动/协议测试均可）。
- 手测：范围「全部」且最后归档的是自建文件夹后，下一封新邮件仍能在 IDLE 下立刻出现。

---

### 10.2 邮箱管理与批量永久删除

邮箱管理（MailboxManageDialog）有两条删除语义，不能混：

| 入口 | 语义 | 可恢复 | 引擎方法 |
| --- | --- | --- | --- |
| 侧栏文件夹右键「清空文件夹」 | 把邮件**移到「已删除」** | 是 | `trashAllFolder` → `moveByFolder` |
| 邮箱管理行的垃圾桶 | **永久删除**（服务器 EXPUNGE + 本地删行） | 否 | `operations.emptyFolder` → `engine.emptyFolder()` |

本节只约束后者（永久删除）及其统计接口。

#### 生命周期与并发

- `folders:usage` 是只读本地 SQL，不发 IMAP；`folders:empty` 进账户同步队列，与 sync / reconcile / archive / backfill 串行。
- 永久清空与「立即归档」互斥（同一队列），同一账户不会同时改同一批行。
- 本地账户（MailDesk）文件夹的清空只动本地库：由主进程提供 `folders:empty-local`（见下），不再由渲染层先 `messages.list` 全量取 id 再 `messages.remove`。
- 引擎 `stopped` / 首次同步暂停时，`folders:empty` 直接拒绝并提示，不排在死引擎里。

#### 数据安全契约（现状问题 → 目标）

1. **逐 UID 校验服务器删除结果**（I13）。`imapflow.messageDelete` 失败返回 `false` 不抛异常：
   - `emptyFolder` 的两次批量删除都要检查返回值；
   - `purgeByFolder` 的逐封补删**不能**在 `messageDelete` 返回 false 时执行 `remaining.delete(uid)`（当前实现会把服务器还在的邮件当已删，随后删本地行，下一轮对账又拉回来）；
   - 删除后用一次完整的 UID 复查得到 `remaining`，以复查结果决定本地删哪些行。
2. **失败路径以服务器实际剩余为准**。当前 `emptyFolder` 任何异常都整箱保留本地行；如果服务器其实已删空，下一轮对账会触发删除守卫 `empty`，导致「本地永远有、服务器已经没」的幽灵文件夹。目标：
   - 确认服务器已空 → 清掉本地全部行；
   - 部分成功 → 只删已确认消失的 UID，未删掉的保留并计入 `failed`；
   - 未完成的批次不需要用户再点一次，下一轮清空从当前状态继续。
3. **清 `pending_flag`**：清空/永久删除后，把该文件夹（或对应 UID）的待推送已读从内存与持久化队列里删掉，避免对已 expunge 的 UID 空推。
4. **清 carry**：`clearFolderMessages` 同时清掉该文件夹的 UIDVALIDITY carry，避免以后重建时把已清空的旧正文重新认领回来。
5. **游标与事实**：服务器确认已空时按现有逻辑把 `lastSyncedUid` 推到 `uidNext - 1`，并顺手写入新的 `server_snapshot`（空）与计数，减少下一轮无意义深度扫描；不改 `sync_epoch` / `modseq` 的历史含义。

#### 进度、事件与诊断

- 新增 `folders:empty-progress`（或通用 `folders:progress`）：`{ folderId, phase: "server" | "local", done, total, deleted, failed }`，逐批推送；确认层显示进度条与计数。
- 完成发 `messages` 事件 + 刷新计数；部分失败时事件照发，UI 必须区分「全部成功」与「部分失败」，不能先清空列表再从库里读回来。
- 每轮写 `sync_pass(kind='empty', folder_id='', mode='full', result={deleted, failed, elapsedMs})`，同归档，供同步状态页诊断。
- 失败原因写 `folder.last_error`（沿用 `setFolderLastError`），健康完成后自动清除。

#### 性能契约（I14）

公司邮箱 + 弱机上的卡死不是单一原因，至少三处同步操作：

1. **占用统计 `folderUsage`**：现在对每封邮件读取 `body_html` / `body_text` 的 BLOB 长度，几万封时是数百 MB 的同步读，主线程会卡数秒。目标：
   - 新增 `message.body_bytes`（或等价的持久化字节数），在正文写入时维护，历史数据分批回填；
   - `folders:usage` 变成 `SUM(body_bytes + 附件 size)`，只扫轻量列；
   - 统计仍按文件夹分组，打开对话框不再触发全表正文扫描。
2. **本地删行**：`clearFolderMessages` 一次 `DELETE` 会为每行触发 FTS 删除触发器。改为每 800 行一个事务 + `setImmediate` 让出事件循环（与删除账户同一套），并在这之后统一重算计数。
3. **服务器批量删除**：不要一次 `messageDelete("1:*")` 后全量 `fetch("1:*")`。按 UID 区间分批（例如 500 封一批）：标记删除 → `EXPUNGE` → 复查该批剩余 → 推一次进度；避免大文件夹一次请求超时和一次分配超大的 UID 数组。
4. 附件缓存清理沿用 `dropMessageCaches()` 的一次 `readdir` 交集实现，不要按 id 逐个 `rm`。

#### 实施状态（2026-12-14）

- 已实施：`emptyFolder` / `purgeByFolder` 检查 `messageDelete` 返回值；`emptyFolder` 失败后按服务器复核结果只删确认消失的本地行；清空后清 `pending_flag` 与 carry；`purgeByFolder` 逐 UID 补删不再把失败当成功。
- 已实施（性能）：迁移 v24 `message.body_bytes`（写正文维护、后台分批回填），`folderUsage` 不再逐封读正文；本地删行每 800 行一批并让出事件循环；服务器按 500 UID 一批删除 + 每批复查 + `folders:empty-progress`；新增 `folders:empty-local` 主进程接口（本地文件夹不再由渲染层取全量 id，并推本地阶段进度）。
- 已实施（收尾）：同一账户 `emptyPromise` 互斥；`sync_pass(kind='empty')`；失败/部分成功写 `folder.last_error`、成功清普通错误；部分失败不再先清列表（交给刷新读回剩余行）；附件下载完成后再核一次 `messageExists`，不会把已清空邮件的缓存目录重新建回来。

#### 测试要求

- 单测：`messageDelete` 返回 false 时本地行保留；部分成功只删确认消失的 UID；清空后 `pending_flag` / carry 清理；`body_bytes` 汇总与回填一致；分批删除的边界（0 / 1 / 800 / 801 行）。
- 故障注入：服务器批量删除中断后，再执行一次清空能收敛到「服务器空 + 本地空」，不触发删除守卫。
- 手测：1 万封以上文件夹在弱机上打开邮箱管理、执行清空，事件循环 p95 保持 < 50ms、窗口可拖动。

### 10.3 长任务的前台可用性（归档 / 批量删除）

**现状问题（2026-12-14 审计）**

- 归档：已有 `archive:progress` 与进度条，但确认层是模态；运行中禁止关闭、Esc、点外部，整个窗口仍然不能操作。**「不阻塞主进程」不等于「用户可以继续用」**，这一条尚未解决。
- 邮箱管理：运行中 `busy` 同样锁住关闭/Esc/点外部，且没有进度；叠加上一节的同步 SQL/整批 DELETE，弱机上会真正卡住主线程。

**目标交互**

1. **确认是模态的，执行不是**：确认框只负责说清「永久删除服务器副本」；用户确认后，操作变成引擎里的后台任务。
2. **允许关闭对话框继续干活**：运行中关闭（按钮 / Esc / 点外部）不取消任务，只收起 UI；文案提示「已在后台继续，完成后会通知」。可选加一个「后台运行」按钮，语义更明确。
3. **进度双通道**：
   - 对话框还开着：显示进度条与 `已处理 / 总数`；
   - 对话框已关闭：在同步状态页对应的账户卡上显示「归档中 / 清空中 + 计数」，完成时 Toast 总结并刷新列表与角标。
4. **不允许取消的破坏性任务**只在安全边界停下（例如一批结束），默认不提供「停止」按钮；关闭窗口不等于取消。
5. **统计不锁界面**：邮箱管理先显示骨架与文件夹列表，占用/数量按文件夹渐进返回（或读缓存聚合），不要求一次性算完才打开。
6. **性能门槛**：长任务期间主进程事件循环 p95 < 50ms（已有指标）；单次同步 SQL 预期在几十毫秒内，超过就分批。

#### 实施状态（2026-12-14）

- 归档：运行中允许关闭/Esc/点外部，任务在引擎继续；完成统一走 `archive` 事件的 Toast 与列表刷新；对话框保留进度条。
- 邮箱管理：运行中允许关闭，确认层显示服务器/本地两阶段进度；完成后由 App 的 Promise 收尾 Toast 与刷新。
- 已实施：同步状态页账户卡显示「清空中」胶囊（与「归档中」并列）。
- 已实施：破坏性任务的「安全点停止」——归档（`archive:stop`）当前一封后收尾、清空（`folders:empty-stop`）当前一批后收尾；已处理的数据保留，结果带 `stopped`，不会写成失败。

**验收**

- 归档 / 清空进行中，用户能切换文件夹、读信、搜索；关掉对话框后任务继续，完成有 Toast。
- 1 万封文件夹清空期间窗口不白屏、不出现「未响应」。
- 邮箱管理打开 1 秒内出现列表与骨架，统计随后补齐，不在打开时卡住。

---

## 11. 性能预算

| 指标 | 目标 | 测量方式 |
| --- | --- | --- |
| 启动到 idle（2 万封） | ≤ 2s | 日志时间戳 |
| 增量 pass（QRESYNC） | p50 ≤ 800ms，p95 ≤ 3s | `sync_pass` |
| 完整扫描（2 万封） | ≤ 60s | `sync_pass` |
| 单次同步阻塞主线程 | 无单任务 > 50ms | `perf_hooks` 事件循环延迟 |
| 常驻内存 | ≤ 250MB + 池窗口 | 进程 RSS |
| 数据库增长 | 正文/附件元数据线性；不重复存二进制 | 文件大小 |

---

## 12. 可观测性

### 12.1 结构化日志

```
[sync] pass account=<id> folder=<path> kind=delta mode=qresync
       uidv=<n> modseq=<n> new=<n> changed=<n> vanished=<n>
       pushed=<n> retries=<n> ms=<n> result=ok
```

失败追加 `error=<code>: <message>`、`phase=<select|fetch|store|commit>`。

### 12.2 计数器（`sync:overview` 扩展）

- `mode`：本趟模式；
- `highestModseqAgeMs`：距上次成功 modseq 的时间；
- `pendingFlags`：持久化待推送数；
- `guardRejections`：本账户累计守卫拒绝；
- `lastPass`：最近一条 `sync_pass` 摘要；
- `reconnects`：会话内重连次数。

### 12.3 诊断

新增只读 IPC `sync:dump`（账户级）：返回 `FolderFacts`、`pending_flag`、最近 20 条 `sync_pass`。不发起 IMAP 请求，用于用户报障时一键导出。

---

## 13. 测试策略

遵循 [docs/testing.md](testing.md)：单测不引 Electron。

### 13.1 纯状态机（主力）

表驱动覆盖：

- QRESYNC：新增、标志变化、VANISHED、`VANISHED EARLIER`、modseq 不变 → noop；
- CONDSTORE：CHANGEDSINCE、UID 集合差；
- 全量：UID 空洞、空箱、部分列表；
- UIDVALIDITY：变化/不变、Message-ID 唯一/缺失/重复、carry 认领；
- 删除守卫：空列表、缺失过半、缺失 49%、pending/archived 排除；
- 标志冲突：UNCHANGEDSINCE 成功/MODIFIED；
- 能力组合：QRESYNC+UIDPLUS、CONDSTORE-only、两者皆无、`noModseq`。

每个用例断言：`plan.mode`、命令序列、`nextFacts`、是否触发守卫。

### 13.2 故障注入

- 在 SELECT、FETCH 中途、事务提交前、事务提交后各断开一次；
- 断言：重启后事实一致，无重复行，无未提交游标；
- 断言：正文不重复下载，附件缓存仍在。

已实现（`src/main/db/resume.test.ts`，数据库层模拟，不连 IMAP）：FETCH 中途断流只保留已 flush 的批次、落库后游标前崩溃重放幂等、批量事务失败整批回滚、UIDVALIDITY 重置与 carry 跨重启及重复重置、pending_move 跨重启与级联。真实进程 kill 仍按手测执行。

### 13.3 协议兼容

- 录制的 IMAP 会话回放：QQ、163、Gmail、Outlook、iCloud、Dovecot；
- **已引入 `imapkit` 6.4.1（postalsys，MIT，约 4.8MB，2026-12 仍在维护）作为 devDependency**：自动测试覆盖 QRESYNC 基线事件、UIDVALIDITY 重置、有无 UIDPLUS 的 MOVE、断线与无 CONDSTORE 降级（`src/main/sync/imapkit.test.ts`）；手动环境 `npm run imapkit` + `imapkit:ctl` 可在界面里跑完整同步链路。它不是 provider 模拟器，QQ 幽灵 UID、iCloud 假 QRESYNC 等仍要真实账户；
- 每个 provider 至少一条“删除、移动、改已读”端到端手测记录。

### 13.4 浸泡

- 72 小时、3 账户、2 万封、弱网模拟（延迟 300ms、1% 丢包）；
- 指标：无未处理异常、无重连风暴（≤ 1 次/分钟）、RSS 无持续增长、`sync_pass` 无长期失败。

---

## 14. 实施计划

| 阶段 | 内容 | 退出标准 |
| --- | --- | --- |
| **P0 基线（1–2 天）** | 加 `sync_pass`、事件循环延迟、`sync:dump`；不改行为 | 能回答“现在每轮做了什么、多久” |
| **P1 持久化（3–5 天）** | v18 迁移；`highest_modseq`、`pending_flag`、`sync_epoch`；持久化对账快照；启动不再深度扫描 | 重启后不重扫；待推送标志不丢；迁移可回滚 |
| **P2 状态机（1–2 周）** | `facts.ts` / `plan.ts` / `executor.ts`；QRESYNC 与 CONDSTORE 路径；全量保留 fallback | QRESYNC 服务器增量零 `1:*`；表驱动单测通过；QQ 行为不变 |
| **P3 安全与重建（1 周）** | 删除守卫；UIDVALIDITY carry 认领；移动幂等；标志冲突；epoch 索引 | 故障注入全过；UIDVALIDITY 重建不丢已读；无误删 |
| **P4 进程拆分（可选，1–2 周）** | 仅指标触发；`utilityProcess` 承载同步 + DB；主进程代理 | 事件循环 p95 恢复；崩溃可单独重启。**指标已接入**：`monitorEventLoopDelay` 随 `sync:overview` 暴露 p50/p95/p99/max，面板底栏可见，等待真实数据再决定是否做 |
| **P5 Provider 硬化（持续）** | QQ/163/Gmail/Outlook/iCloud/Dovecot 矩阵；浸泡 | 72h 浸泡通过；已知坑表更新 |

**发布策略**：P1/P2 用设置项 `syncEngineV2` 门控；默认关闭，内部账户先开；观察一周无回归再默认开启。P3 的安全逻辑始终生效，不依赖门控。

**文档同步**：P1 更新 [docs/data-model.md](data-model.md) 并追加迁移记录；P2/P3 更新 [docs/sync.md](sync.md) 与「变更记录」；新踩的坑写入 [docs/pitfalls.md](pitfalls.md)。

---

## 15. 验收标准

- [ ] 同一账户连续运行 30 天，`(folder_id, uid)` 无重复，搜索无重复结果。
- [x] 在 SELECT、FETCH、事务提交前、提交后分别 kill 进程，重启后续跑，正文不重复下载。（数据库层故障注入见 `src/main/db/resume.test.ts`；真实进程 kill 仍按手测清单执行）
- [x] UIDVALIDITY 变化后，已读/星标恢复率 ≥ 99%（有 RFC Message-ID 的邮件）；附件缓存不丢。（单测覆盖认领路径；真实重置待手测确认）
- [x] 服务端返回空列表/缺失过半时，本地零删除，面板可见 `guard:*`。
- [ ] QRESYNC 服务器上，一次增量不出现 `FETCH 1:*`；`sync_pass` 显示 `mode=delta-qresync`。
- [ ] QQ 账户行为与改造前一致：IDLE 不推送靠轮询；MOVE 无 UIDPLUS 靠对账；多 UID EXPUNGE 补删。
- [ ] 同步期间主进程事件循环 p95 延迟 ≤ 50ms（不含附件大流量）。
- [x] 所有新增决策逻辑有表驱动单测；`npm test` 通过。
- [x] `npm run typecheck`、`npm run check:docs` 通过。

---

## 16. 风险与回退

| 风险 | 影响 | 缓解 |
| --- | --- | --- |
| 服务器 QRESYNC 实现有 bug（iCloud/James 类） | 增量错乱 | 能力探测 + 回退 CONDSTORE；`noModseq` 直接降级；保留 12h 完整扫描 |
| Message-ID 缺失/重复 | 重建时无法认领 | 指纹回退；不唯一则保留两份，不自动合并 |
| 大邮箱迁移耗时 | 首启卡顿 | 迁移分批、可中断；事实列默认空，不阻塞启动 |
| 迁移后查询变慢 | 列表卡 | 新索引 `(folder_id, sync_epoch)`、`(folder_id, message_id)`；EXPLAIN 验证 |
| 双分支继续漂移 | 维护翻倍 | 若确定 Electron，冻结 Tauri 同步层；状态机规范保持语言中立，供未来移植 |
| imapflow 行为变化 | 增量路径回归 | 锁定版本；协议回放测试；升级前跑 provider 矩阵 |

**回退**：schema 只增不改；关闭 `syncEngineV2` 即回到旧路径，新增列被忽略；`pending_flag` 保留不删，重新开启后继续推送。

---

## 17. 待决问题

1. **是否在 P3 引入 `message_location`**，彻底解耦身份与 UID？收益大，但查询改动面大；建议先 carry，观察 UIDVALIDITY 重置频率。
2. **UIDVALIDITY 重建是否搬正文**？当前设计只搬元数据，正文重下；若用户流量敏感，可对 ≤ 1MB 的正文做 carry。
3. **进程拆分的触发阈值**是否需要更保守（例如只在账户数 ≥ 5 时）。
4. **Gmail 标签**是否纳入后续版本；本次不做，但事实模型不应阻碍。
5. ~~无 UIDPLUS 的自动归档策略~~ **已定（2026-12-14）：方案 D**——删除前 `SEARCH DELETED` 预检，存在其它待删除邮件就跳过这一封，确认干净后才 `EXPUNGE`；详见 §10.1。

---

## 附录 A：Pass 迁移表（实现对照）

| 当前 | 观察 | 下一模式 | 关键动作 |
| --- | --- | --- | --- |
| any | `uidValidity` 不一致 | reset | epoch+1、carry、重新拉头 |
| any | 认证/TLS 失败 | 终止 | 置错误，不重试 |
| delta-qresync | `highestModseq` 缺失 | delta-condstore/full | 降级 |
| delta-qresync | 观察完整 | 提交 | 应用 vanished/flags、拉新头 |
| delta-condstore | UID 集合完整 | 提交 | 差集 + 守卫 |
| full-scan | 分块失败 | 中止 | 不删除、不推进游标 |
| 任一 | 服务端返回空/缺失过半 | 守卫拒绝 | 不删、记错误 |

## 附录 B：命令与事件契约（新增部分）

| 命令 | 作用 |
| --- | --- |
| `SELECT_QRESYNC(folder, uidValidity, modseq)` | 带增量参数选中 |
| `FETCH_CHANGED_SINCE(modseq)` | 只取变化标志 |
| `FETCH_HEADERS(from, to, budget)` | 分窗取头部 |
| `STORE_FLAGS(uids, seen, baseModseq)` | 带 `UNCHANGEDSINCE` 推送 |
| `UID_SET(folder)` | CONDSTORE 路径取当前 UID 集合 |
| `APPLY_DELTA(obs)` | 单事务落库 + 推进事实 |

事件沿用现有 `SyncEvent`；`state` 增加可选字段 `mode`、`guard`，不破坏旧消费方。

## 附录 C：Provider 坑位

| Provider | 已知行为 | 对应策略 |
| --- | --- | --- |
| QQ | 幽灵 UID；MOVE 无 UIDPLUS；多 UID EXPUNGE 漏删；IDLE 不推送；ENVELOPE 只有地址本地部分 | 轮询兜底；对账认领；逐封补删；取原始 To/Cc |
| 163 | 授权码；频率限制 | 认证错误文案；退避 |
| Gmail | X-GM-EXT-1；All Mail/Trash 语义；实测只走 CONDSTORE、未见 QRESYNC（2026-12-16）；同一封邮件在 INBOX / 所有邮件 / 重要 各占一行 | 只同步启用文件夹；跨文件夹重复行是文件夹模型的预期，非去重错误；详见 `docs/testing.md` §4.2 |
| Outlook/365 | 限流、ID 要求、层级文件夹 | 退避；连接参数带 ID（后续） |
| iCloud | 广告 QRESYNC 但 ENABLE 无 ENABLED 行 | imapflow 已处理；仍保留降级 |
| Dovecot | 完整 QRESYNC/CONDSTORE | 主力测试环境 |

## 附录 D：Tauri 分支处理

如果未来确定 Tauri 是产品方向：

- **不要**在 Tauri 上继续用 `imap 2.4` 堆同步逻辑；它没有 QRESYNC/CONDSTORE 增量 API，追不上本设计。
- 把本文的 `FolderFacts`、`planPass()` 迁移表、删除守卫、carry 规则**按语言中立规范**移植到 Rust。
- 协议层换 `io-imap`（MIT/Apache，阻塞 light client，支持 QRESYNC/CONDSTORE/IDLE/UIDPLUS/MOVE/流式），或 `async-imap`（需引入 async runtime）。
- 两个分支不要并行维护同步引擎；先定分支，再投入。

## 变更记录

| 日期 | 变更 |
| --- | --- |
| 2026-12-13 | 初稿：决策、事实模型、状态机、实施计划与验收标准 |
| 2026-12-13 | 补数据库层故障注入测试（断流 / 事务回滚 / 跨重启），更新实施状态与验收勾选 |
| 2026-12-14 | 补 §10.1「归档（自动存档）与同步引擎的边界」：生命周期/重连补跑、候选必须 enabled、`messageDelete` 返回值契约、无 UIDPLUS 的 EXPUNGE 风险、队列与 IDLE 收尾、pending_flag 清理、`sync_pass` 诊断；新增 I11/I12 与 §17.5 待决问题 |
| 2026-12-14 | 补 §10.2「邮箱管理与批量永久删除」与 §10.3「长任务的前台可用性」：区分可恢复的 trashAll 与永久 empty；`messageDelete` 返回值逐 UID 校验、失败以服务器实际剩余为准（避免守卫幽灵）、清 pending_flag/carry、进度/`sync_pass(kind='empty')`；`body_bytes` 聚合替代占用统计扫正文、删行分批 + 让出事件循环、服务器删除按 UID 分批；归档/批量删除确认后转为后台任务、允许关闭对话框。新增 I13/I14 |
| 2026-12-14 | §10.2 数据安全第一批实施：`emptyFolder` 检查批量删除返回值并按服务器复核结果只删已消失的本地行；`purgeByFolder` 逐 UID 补删不再把 `false` 当成功；清空后清 `pending_flag` 与 carry。性能项与 §10.3 前台可用性仍未实施 |
| 2026-12-14 | §10.2/§10.3 第二批实施：v24 `message.body_bytes` + 后台回填、占用统计提速；清空文件夹本地分批删行、服务器按 500 UID 分批 + `folders:empty-progress`、`folders:empty-local`；归档与邮箱管理运行中允许关闭对话框，归档完成 Toast 统一在 App 处理 |
| 2026-12-14 | §10.2/§10.3 收尾：清空文件夹 `emptyPromise` 互斥、`sync_pass(kind='empty')`、`folder.last_error`、部分失败 UI 保留剩余行、本地清空也推进度；附件下载完成复查消息是否仍存在，避免清空后缓存目录被重建；面板新增「清空中」胶囊 |
| 2026-12-14 | §10.3 安全点停止：新增 `archive:stop` / `folders:empty-stop`，归档当前一封、清空当前一批后收尾；已归档/已删除的数据保留，结果标记 `stopped`（不写失败），UI 的「停止」按钮与完成提示按此区分 |
