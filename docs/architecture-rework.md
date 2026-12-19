# MailDesk 架构审计与整改方案

> 状态：历史设计记录（第 1–5 期已实施；现行架构见 [docs/architecture.md](architecture.md)）。第 4 期同步引擎拆分已收尾：`engine.ts` 3,135 → 1,120 行，逻辑拆入连接/同步轮次/消息/归档/清空/预取/回溯/首次同步/对账/生命周期/快照等 18 个引擎领域模块，剩余仅字段声明、构造函数装配、状态切换与薄转发（评审决定不再为行数继续拆）。typecheck / check:docs / 34 文件 230 例单测通过；真实账户回归待用户冒烟
> 日期：2026-12-16
> 涉及分支：`main`
> 现有实现：见 [docs/sync.md](sync.md)、[docs/data-model.md](data-model.md)、[docs/attachments-page.md](attachments-page.md)、[docs/attachments-audit.md](attachments-audit.md)

本文记录 2026-12-16 架构审计的结论、目标结构，以及分期整改的范围、步骤与验收标准。每期落地后，行为细节并入对应实现文档，本文保留决策与阶段状态。

---

## 0. 审计结论

分层边界本身是成立的：渲染进程只通过 `window.mail` 访问能力，主进程按 `db/` / `sync/` / `attachments*` / `ipc/` 划分，共享类型与 zod 校验在 `src/shared`，生产 CSP、`sandbox`、`contextIsolation` 均已开启。问题集中在**复杂度集中**与**契约/生命周期靠人肉维护**。

| 级别 | 问题 | 证据 |
| --- | --- | --- |
| P1 | `SyncEngine` 单类 3,135 行、~70 个方法、40+ 可变字段，混合连接/同步/归档/消息操作/预取/对账/定时器；没有任何测试覆盖 `engine.ts` 或 `manager.ts` | `src/main/sync/engine.ts` |
| P1 | `sync/manager.ts` 993 行，混合引擎注册表、事件总线、下载队列、附件列表、消息操作、广播与 Electron 窗口 | `src/main/sync/manager.ts` |
| P1 | `App.tsx` 2,087 行、40 个 `useState`、18 个 `useEffect`；刷新靠 `folderTick` / `refreshTick` / `unreadTick` 粗粒度计数器；演示模式分支（`live`）出现 56 处；无 ErrorBoundary | `src/renderer/src/App.tsx`、`src/renderer/src/main.tsx` |
| P1 | IPC 契约在 `channels.ts` / `shared/types.ts` / `preload` / `ipc/index.ts` 四处手写；`invoke` 返回 `any`，类型无编译期联动 | `src/shared/channels.ts`、`src/preload/index.ts`、`src/main/ipc/index.ts` |
| P2 | 附件导出层反向依赖 `sync/manager.ts`，多个模块级单例（`active` / `downloads` / `pruneTimer`），纯 fs 逻辑与 Electron 混写 | `src/main/attachments-export.ts`、`src/main/attachment-batch.ts` |
| P2 | 退出时 `stopSync()` + `closeDb()` 不等待在途异步写（`stopAndDrain` 本身也只等 queue/backfill） | `src/main/index.ts`、`src/main/sync/engine.ts` |
| P2 | 错误处理不一致：渲染层 25 处 `.catch(() => undefined)`，主进程个别 `console.error` 未走 `logger` | `src/renderer/src/App.tsx` 等、`src/main/ipc/index.ts` |
| P3 | 巨型组件（MessageList 1,609 / AttachmentsPage 1,450 / Reader 1,223 / SyncStatusPage 1,152）；重复格式化函数；`folderCacheRef` 删除账户/本地文件夹时不失效 | 见各文件 |

不在本期整改范围：引入新依赖、进程拆分（utilityProcess）、替换 imapflow、重做 UI 视觉、改变列表数据模型（是否分页需要单独评估并先改 PRD）。

---

## 1. 目标结构

```
src/shared/
  channels.ts      通道名（保持不变）
  contract.ts      唯一 IPC 契约：INVOKE 入参 schema + 返回类型、EVENTS payload 类型
  schema.ts        业务 schema（被 contract 引用）
  types.ts         领域类型与 MailApi

src/main/
  ipc/
    handle.ts      泛型 handler 包装：自动校验 + 返回类型约束
    index.ts       只做调用转发
  sync/
    engine.ts       SyncEngine 门面：状态切换、串行队列、控制器装配与薄转发
    connection-host.ts / lifecycle.ts / condstore.ts   连接、定时器与重连、增量能力
    sync-pass.ts / first-sync-flow.ts / reconcile-account.ts / backfill.ts   同步轮次与状态机
    prefetch.ts / archive-control.ts / empty-control.ts / archive-pass.ts / empty-pass.ts   预取/归档/清空控制
    message-ops.ts / message-facade.ts / operations.ts   消息与文件夹写操作
    attachment-service.ts / attachment-download.ts / pending-flags.ts / server-events.ts / snapshot.ts / body-fetch.ts   附件、待推送标志、服务器事件、快照与正文
    events.ts / engine-registry.ts / download-tracker.ts / broadcast.ts / manager.ts   事件、引擎生命周期、下载任务表、广播与兼容门面
  attachments-fs.ts    纯文件系统辅助（可测）
  attachments-export.ts   注入下载/广播/对话框依赖
  attachment-batch.ts    可实例化的批量执行器

src/renderer/src/
  App.tsx          布局壳：组装 hooks 与弹窗
  hooks/           useAccounts / useFolders / useFolderMessages / useMessageBody / useSyncFeed ...
  lib/data-source.ts  实时与演示数据源统一接口
```

依赖方向：`attachments-fs` ← `attachments` ← `attachment-download`；导出与批量只依赖注入接口；同步领域模块不直接 import Electron 窗口 API。

---

## 2. 分期计划

### 第 1 期：IPC 契约类型化（已实施）

**目标**：新增一个通道只改 `contract.ts` 与业务 handler，入参/返回类型由编译器保证，去掉 handler 内重复的 `parse(...)`。

**设计**

1. `src/shared/contract.ts`：
   - `InvokeResults`：通道名 → 返回类型（结构上必须与 `MailApi` 对应方法兼容，由 preload 处的 `const api: MailApi` 做编译期检查）。
   - `INVOKE`：通道名 → `{ payload: ZodType }`，键集合与 `InvokeResults` 一致（`satisfies` 约束）。统一为单 payload：无参通道用 `z.undefined()`；多位置参数的旧 handler（`foldersSetEnabled` / `foldersRenameLocal` / `archiveSave` / `archivePreview`）合并为对象 payload，只改 preload 与 handler，`MailApi` 对外签名不变。
   - `accountsTest` / `accountsDiscover` 的 payload 为 `z.unknown()`：这两个通道的既有行为是校验失败返回 `{ ok: false, code: "bad-request", message: "请检查邮箱地址、主机与端口" }` 而不是抛错，保留 handler 内 `safeParse`。
   - `EventPayloads` + `EVENT_KEYS`：主进程 → 渲染层的事件通道与 payload 类型（含 `attachmentsDownloads` 同时作为 invoke 与事件使用的历史情况）。
2. `src/main/ipc/handle.ts`：`handle(key, fn)` 包装 `ipcMain.handle`，按契约 schema `safeParse`，失败抛 `bad-request`，并约束返回值满足 `InvokeResults[key]`。
3. `src/main/ipc/index.ts`：全部 handler 改用 `handle(...)`，删除本地 `parse` 与重复 schema。
4. `src/preload/index.ts`：新增泛型 `invoke` / `subscribe` 辅助函数，替换全部手写监听器样板；`MailApi` 结构不变。
5. `scripts/check-docs.mjs`：通道对齐改为核对 `contract.ts`（`INVOKE` 键 ⊆ `CH`、`EVENT_KEYS` ⊆ `CH`、每个 `INVOKE` 键都有 `handle("…")` 注册），并保留未用通道警告。
6. 文档：新增本文；`AGENTS.md` 事实来源加入本文；`docs/testing.md` 无需变化（第 1 期不新增单测；`handle` 依赖 Electron，纯契约形状由 typecheck 覆盖）。

**验收**：`npm run typecheck`、`npm run check:docs`、`npm test` 通过；`ipc/index.ts` 不再出现 `parse(`；渲染层零改动；手工冒烟账户列表、打开文件夹、打开邮件、附件操作、同步事件。

**回滚**：每批按领域提交；contract 与 preload/handler 同批切换，任一领域可独立回退。

### 第 2 期：拆 `sync/manager.ts`，理顺附件依赖（已实施）

- 抽 `sync/events.ts`：`listeners`、`onSyncEvent`、`emitSync`；窗口广播通过启动时注入的 `broadcast(channel, payload)` 实现。
- 抽 `download-tracker.ts`：纯内存任务表 + 节流时钟注入，进 vitest。
- 拆分 `manager.ts` 为 `engine-registry.ts` / `attachment-service.ts` / `operations.ts`，原文件保留兼容 re-export。
- `attachments-export.ts` 改为 `createAttachmentExporter(deps)` 注入下载、取消、抑制预取、广播、对话框；纯 fs 逻辑移入 `attachments-fs.ts`。
- `attachment-batch.ts` 改为可实例化 runner，抽出纯去重/跳过/聚合函数并补状态机测试。
- 更新 `docs/sync.md`、`docs/attachments-page.md`、`docs/attachments-audit.md`、`docs/testing.md`。

**验收**：依赖方向单向；新增 ≥6 条单测；附件批量、归档、移动回归通过。

### 第 3 期：渲染层拆分与定点刷新（已实施）

- `lib/invalidation.ts`：`SyncEvent` → `{ folders, messageFolders: Set, unread }` 失效描述；`useSyncFeed` 只产出失效信息。
- 领域 hooks：`useAccounts`、`useFolders`、`useFolderMessages`、`useMessageBody`；弹窗状态归并。
- 列表只在当前文件夹失效时重拉；`folderCacheRef` 在删除账户/本地文件夹时清除对应 key。
- `lib/data-source.ts`：实时与演示数据源统一接口，删除业务分支里的 `live` 判断。
- 拆 `AttachmentsPage` / `AccountDialog` 的数据编排与展示；复用 `lib/format.ts`，删除局部重复格式化。
- `main.tsx` 加 ErrorBoundary；新增统一 `reportError`，逐步替换用户操作路径上的静默 catch。
- 更新 PRD（若有可感知交互变化）与 `docs/testing.md`。

**验收**：`App.tsx` < 900 行（当前 886 行）；业务代码无 `live` 分支（演示/实时差异收口在 `lib/data-source.ts`）；非当前文件夹事件不触发列表重查（`lib/invalidation.ts` + 单测）；typecheck + 用户肉眼验收。

**实施备注**：`AttachmentsPage` 的数据编排此前已在 `use-attachments`；`AccountDialog` 已拆为 `hooks/use-account-form.ts`（字段/测试/保存/发现/向导编排）与 `components/AccountSteps.tsx`（三步展示组件），弹窗本身只做壳。

### 第 4 期：`SyncEngine` 拆分与可靠停机（已实施）

- `WorkTracker`：统一登记 queue、归档、清空、回溯、附件下载；`stopAndDrain` 等待全部登记项并带超时。
- 抽 `ConnectionHost`（连接、worker 连接、健康检查、断开回收）与 `lifecycle`（重连退避、轮询/对账/归档定时器）。
- 抽轮次模块 `sync-pass` / `first-sync-flow` / `reconcile-account` / `backfill` / `archive-pass` / `empty-pass` / `message-ops` / `prefetch` 等，依赖注入端口；纯逻辑 `plan` / `guards` / `work-tracker` 等已有 vitest 覆盖。
- `SyncEngine` 保留账户级门面，对外方法签名不变。
- `main/index.ts`：`before-quit` 首次 `preventDefault` → `await stopAllWithTimeout(5s)` → `closeDb()` → `app.quit()`。
- 更新 `docs/sync.md`、`docs/sync-engine-rework.md`。

**实施备注**：`WorkTracker`、`stopAndDrain`（覆盖 queue/backfill/archive/empty + 附件 `whenIdle`）、`before-quit` 优雅停机、`message-ops.ts` / `archive-pass.ts` / `empty-pass.ts` 已落地，`engine.ts` 3,135 → 2,478 行，新增 `work-tracker.test.ts`（5 例）。续一轮再抽出 `connection-host.ts`（主连接/正文 worker/健康检查/断开回收）与 `sync-pass.ts`（`syncFolder` / `syncFolderOnce` + 断流重试），随后再抽出 `prefetch.ts`（自动预取队列/重试/暂停）、`backfill.ts`（历史回溯与旧数据修补）、`first-sync-flow.ts`（首次同步状态机/暂停恢复）、`reconcile-account.ts`（账户级对账编排）、`pending-flags.ts`（待推送已读推送/清理）、`server-events.ts`（VANISHED/FLAGS 落库与合并上报）、`lifecycle.ts`（定时器与断线重连调度/兜底轮询）、`condstore.ts`、`body-fetch.ts`、`snapshot.ts`、`message-facade.ts`（已读登记/移动/整箱已读/本地变更刷新/进入 IDLE）、`archive-control.ts`（归档互斥/停止/定时触发）与 `empty-control.ts`（清空互斥/停止），`engine.ts` 1,120 行（较整改前减少约 64%）。剩余主要是字段声明、构造函数装配、状态切换与对外薄转发；评审决定引擎拆分到此结束（继续拆只搬动状态字段/装配代码，收益低、回归风险高）；真实账户同步/归档/移动回归需手测。

### 第 4.5 期（可选，需先改 PRD）：大文件夹列表

测量万封文件夹的 `listMessages` 耗时与 IPC 序列化体积后，再决定是否改为窗口返回 + 追加加载。PRD 当前明确“一次返回全部、不做渐进分页”，此期需用户确认。

### 第 5 期：清理与收尾（已实施）

- 主进程 `console.error` 改走 `logger`；`db/index.ts` 的 user_version 对齐逻辑在 `docs/data-model.md` 标注为历史兼容。
- 统一错误上报：后台静默刷新集中收口，用户主动操作失败必须可见。
- 删除重复工具函数；`folderCacheRef` 失效补齐。
- 评估 `db` 层 prepared statement 缓存（先基准验证）。

---

## 3. 约束

- 每期结束跑 `npm run typecheck`、`npm run check:docs`、`npm test`；不改用户可见行为时不改 PRD，改行为前先改 PRD 并递增版本。
- 不新增依赖；不动 `src/renderer/src/components/ui/` 生成物。
- 保持提交粒度：一次提交只做一件事，中文 Conventional Commits。
