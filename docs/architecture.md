# 当前架构索引

> 状态：现行（2026-12-19）
> 用途：回答「某个东西应该放在哪、能依赖谁、改哪里会影响到谁」。产品行为看 [PRD](PRD.md)，
> 同步实现看 [sync.md](sync.md)，渲染实现看 [rendering.md](rendering.md)，数据层看 [data-model.md](data-model.md)。
> 阶段性改造方案（[architecture-rework.md](architecture-rework.md)、[sync-engine-rework.md](sync-engine-rework.md)、
> [first-connect-experience.md](first-connect-experience.md)）是历史设计依据，现状以本文和当前源码为准。

## 1. 分层与依赖方向

```
渲染层 src/renderer/src
      │  window.mail（preload 暴露的 MailApi）
      ▼
契约层 src/shared（types / channels / contract / schema）
      │  ipcRenderer.invoke / on
      ▼
主进程 src/main
  ├─ ipc/         参数校验、通道注册、错误收口
  ├─ sync/        同步引擎、附件下载/预取、首次同步、归档
  ├─ db/          SQLite 读写与迁移（唯一数据源）
  ├─ net/         探测、连接参数、诊断（诊断界面已下线）
  ├─ security/    凭据加密
  └─ attachments* 缓存目录、导出、批量任务编排
```

依赖只允许从上往下，**禁止反向与跨层直连**：

- `src/renderer/**` 不能 import `electron`、`node:*` 或 `src/main/**` / `src/preload/**`；需要主进程能力时先加 `MailApi` 类型 → 通道 → `contract` → handler。
- `src/main/db/**` 不能 import `sync/`、`ipc/`、`renderer/`、`preload/`、`electron`；数据库层只做持久化，不反向调用业务编排。
- `src/shared/**` 只能依赖第三方纯库（zod）；不能依赖 `main` / `renderer` / `preload` / Node 内建 / electron——它同时被渲染层加载。
- `src/preload/**` 只能依赖 `electron` 与 `@shared/*`；`src/main/**` 不能依赖 `renderer` / `preload`。

上述规则由 `npm run check:arch`（已并入 `npm run check:docs`）扫描，违规会直接失败；同时列出超过 800 行的热点文件（warning）。

## 2. IPC 与契约

- `src/shared/types.ts`：面向渲染层的类型（`MailApi` 等）。
- `src/shared/channels.ts`：通道名的唯一来源 `CH`。
- `src/shared/contract.ts`：`INVOKE` 入参 schema 与 `InvokeResults` 返回类型；`EVENT_KEYS` 事件白名单。
- `src/preload/index.ts`：把 `MailApi` 映射到 `invoke` / `subscribe`，是渲染层唯一出口。
- `src/main/ipc/index.ts`：`handle(...)` 统一校验入参、错误包装；`handle.ts` 负责泛型约束。
- dev-only 工具（如 `devResetFirstSync`）统一由 `import.meta.env.DEV` 构建期门控，生产构建整段树摇；共享注册表保留惰性通道名与 schema 键只为类型对齐。

新增一个能力的顺序：先定 `src/shared/types.ts` 的方法与返回 → 加 `channels.ts` 键 → 加 `contract.ts` schema/结果 → 加主进程 handler → 加 preload 方法 → 最后接 UI。改契约后跑 `npm run check:docs`（校验通道与 handler 对齐）和 `npm run typecheck`。

## 3. 主进程目录职责

| 目录 / 文件 | 职责 | 边界 |
| --- | --- | --- |
| `main/index.ts` | 应用生命周期、窗口、托盘、停机编排 | 不写业务 SQL |
| `main/ipc/` | 通道注册、入参校验、转发 operations / manager | 不直接写 SQL |
| `main/sync/engine.ts` | 引擎编排：连接、轮询、同步轮次、首次同步与回溯调度 | 细节下沉到下列子模块；只保留编排与对外三个附件转发方法 |
| `main/sync/first-sync-flow.ts` / `sync-pass.ts` / `bodies.ts` / `backfill.ts` / `reconcile*.ts` / `archive*.ts` / `empty-*.ts` | 首次同步状态机、文件夹单轮、正文链、历史回溯、对账、归档、清空 | 通过注入的上下文协作，不直接碰窗口 |
| `main/sync/attachment-download.ts` / `download-tracker.ts` / `attachment-service.ts` | 附件流式下载、任务表/排队、分页查询 | 0 字节附件直接落空文件；下载不进 `schedule()` 串行队列 |
| `main/db/` | SQLite 访问的唯一实现 | 拆分为 `messages.ts`（消息读写/移动/删除/归档）、`message-body.ts`（正文与附件元数据写入/正文缺口查询）、`message-rows.ts`（行类型与映射，供查询模块共享）、`search.ts`（FTS / LIKE 搜索）、以及各领域表模块 |
| `main/attachments.ts` / `attachments-fs.ts` / `attachments-export.ts` / `attachment-batch.ts` | 缓存目录与 LRU、落盘辅助、导出/预览、批量串行执行 | 路径计算只在主进程；文件名清洗等纯函数放 `attachments-fs.ts` 进单测 |
| `main/security/` | 凭据加密存储 | 其他层不直接读密文细节 |

新增数据库函数时按职责放进对应 `db/*.ts`；需要共用行类型/列映射放 `db/message-rows.ts`，不要再回到 `messages.ts` 堆新领域。

## 4. 渲染层结构

| 位置 | 职责 |
| --- | --- |
| `App.tsx` / `WorkspacePane.tsx` | 组合根：页签、画布切换、全局弹窗/快捷键接线 |
| `components/sync/` | 同步状态页子组件：`SyncAccountCard`（账户卡 + 指标）、`SyncFolderTable`、`SyncEventTimeline`、`sync-format.ts`（纯格式化与状态样式） |
| `components/attachments/` | 附件页子组件：`AttachmentRow`、`AttachmentsHeader`（含列宽把手）、`AttachmentsFooter`、`AttachmentsRemoveDialog` |
| `components/message-list/` | 邮件列表子组件：`MessageRow`（`CompactMessageRow` / `StandardMessageRow`）、`GroupHeader`、`VirtualRow`、`CompactHeader`、`MessageListBars`（搜索/多选条）、`MessageListStates`（骨架/空态）；`hooks/use-message-list-columns.ts` 管列宽与 gutter，`lib/message-list-cols.ts` 为纯常量与校验 |
| `components/reader/` | 阅读器子组件：`ReaderHeader`（主题/发件人/操作/收件人）、`ReaderRecipients`、`AttachmentChips`（附件卡片 + 状态）、`PreviewOverlay`（图片预览层）、`SenderDrawer`（该发件人的邮件抽屉）、`PlainBodyBlock` |
| `components/message-list/` 之外 | `MessageList.tsx`（约 539 行，列表编排） |
| `components/html-body/` | `prepareHtml.ts`（DOMPurify 清洗 + 远程图片拦截 + 内联样式处理）、`body-effects.ts`（深色正文滤镜、对比度兜底、滚动框放开、引用折叠、失败图片）；`lib/html-body-css.ts` 为纯 CSS/颜色辅助 |
| `components/Reader.tsx` / `HtmlBody.tsx` | 阅读器与正文 iframe 编排（`Reader` 约 567 行、`HtmlBody` 约 399 行；iframe 测量与键盘/右键桥接仍留在 `HtmlBody`） |
| `hooks/` | 页面级状态与数据编排（`use-attachments.ts`、`use-attachment-columns.ts`、`use-sync-feed.ts`、`use-mail-actions.ts` 等） |
| `lib/` | 可单测纯逻辑：视图模型、分组、格式化、附件状态/选择/列宽、快捷键归一化、dev 模拟 |
| `components/ui/` | CupertinoUI 生成控件（除既有项目调整外不手改） |

原则：组件只投影 `hooks` 的状态；纯计算/状态映射放 `lib/` 并补单测；跨页复用优先抽 `hooks/lib`，不要跨组件 import 内部函数。

## 5. 热点文件与放置新代码的约定

`npm run check:arch` 会列出超过 800 行的非测试源码。当前热点（2026-12-19）：

- `main/sync/engine.ts`（约 1151 行；只按明确新职责再拆）
- `App.tsx`、`shared/types.ts`（契约/组合根可继续增长，但保持单处定义）

已完成拆分：`SyncStatusPage` → `components/sync/`；`AttachmentsPage` → `components/attachments/`；`MessageList` → `components/message-list/`；`Reader` → `components/reader/`；`HtmlBody` → `components/html-body/` + `lib/html-body-css.ts`；`db/messages.ts` → `message-rows.ts` / `message-body.ts` / `search.ts`。

约定：

1. 超过 1000 行的文件新逻辑优先放新文件；
2. 每次改热点顺手抽一块纯逻辑或子组件，行为不变、测试通过即可提交；
3. 不为了行数把相关代码切碎：一个模块仍应能用一句话说清职责；
4. 新增跨层依赖前先问是否违反第 1 节规则；需要例外时先改本文件并说明原因。

## 6. 文档与验证入口

- 改同步链路：更新 [sync.md](sync.md) 并追加变更记录。
- 改 schema / 迁移 / 搜索 SQL：更新 [data-model.md](data-model.md)。
- 改 UI 行为 / 布局 / 文案：先改 [PRD.md](PRD.md) 并追加版本记录，再改代码。
- 改渲染：参考 [rendering.md](rendering.md)；踩坑写 [pitfalls.md](pitfalls.md)。
- 改完统一跑：`npm run typecheck`、相关单测（`npm test`）、`npm run check:docs`（含 `check:arch`）。

## 7. 变更记录

| 日期 | 内容 |
| --- | --- |
| 2026-12-19 | 新建当前架构索引；同期完成架构检查脚本（`scripts/check-architecture.mjs`，并入 `check:docs`）、`SyncStatusPage` / `AttachmentsPage` 子组件拆分、`db/messages.ts` 拆出 `message-rows.ts` / `message-body.ts` / `search.ts` |
| 2026-12-19 | `Reader.tsx` 1228 → 约 567 行、`HtmlBody.tsx` 793 → 约 399 行：拆出 `components/reader/`（`ReaderHeader` / `ReaderRecipients` / `AttachmentChips` / `PreviewOverlay` / `SenderDrawer` / `PlainBodyBlock`）、`components/html-body/`（`prepareHtml` / `body-effects`）与 `lib/reader.ts` / `lib/html-body-css.ts`，补纯逻辑单测 |
| 2026-12-19 | `MessageList.tsx` 1611 → 约 540 行：拆出 `components/message-list/`（行组件按紧凑/标准分开、组头、虚拟行、紧凑表头、搜索/多选条、骨架/空态）与 `use-message-list-columns` / `lib/message-list-cols.ts`；补列宽校验单测 |
