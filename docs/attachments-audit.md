# 附件系统审计（2026-12-15）

> 状态：审计完成，P0 / P1 / P2 修复已落地（2026-12-15）。
>
> 范围：`src/main/attachments.ts`、`src/main/attachments-export.ts`、`src/main/sync/attachment-download.ts`、
> `src/main/sync/archive.ts`、`src/main/sync/engine.ts`（正文/复制/归档调用点）、`src/main/db/attachments.ts`、
> `src/main/db/messages.ts`（`setMessageBody` / `duplicateMessage`）、`src/main/sync/manager.ts`（下载管理器）、
> 以及附件页 / 阅读器的状态投影。行为口径以 PRD FR-04.5 / FR-09 / FR-11 与 `docs/attachments-page.md` 为准。

## 1. 现状与结论

主链路是稳的：流式落盘（`.part` 改名）、2MB 分窗 + 瞬时错误重试、stalled watchdog、尾包兜底、
prefetch 去重与 worker-only、删除/清空/删账户后的 `messageExists` 复查、复制/归档前校验缓存文件、
EML APPEND 前校验缓存存在。

审计发现 6 个会丢数据或留下不可恢复孤儿的问题，以及 7 个状态/一致性问题，均在本轮修复；
另有一批性能、文档与测试缺口一并收口。

## 2. 发现与修复

### P0（数据丢失 / 不可恢复）

| # | 问题 | 位置 | 修复 |
| --- | --- | --- | --- |
| 1 | LRU 只保护 `archived_at`，不保护本地文件夹里的附件（「复制到本地」生成的邮件 `archived_at` 为 NULL，缓存是唯一副本） | `attachments.ts` prune、`db/messages.ts` `archivedMessageIdSet` | 保护集合改为 `archived_at IS NOT NULL OR folder.local = 1`（`protectedMessageIds`，按 500 分块查询） |
| 2 | 保护集合查询失败时 catch 后当作空集合继续删；大 `IN` 可能撞 SQLite 参数上限 | `attachments.ts` prune | 查询分块；查询失败直接跳过本轮 prune（fail-closed） |
| 3 | prune 不检查 `rm` 是否成功就扣减总量并返回「已删」；`.part` 半截文件也在扫描范围 | `attachments.ts` prune / collectEntries | 只统计真正删除成功的条目；跳过 `.part`；prune 并发去重（同一次运行共享 Promise） |
| 4 | 归档 / 复制到本地只信 DB 的 `cachedAt`，不检查文件存在就删服务器副本或跳过拷贝 | `sync/archive.ts:114`、`sync/engine.ts` 两处 | 去掉 `cachedAt` 跳过，统一走 `cacheAttachment`/`download`（内部用 `cachedFile` 校验并补下） |
| 5 | `setMessageBody` 重建附件行使用新随机 id，丢 `cached_at` / `local_path`、留下孤儿缓存目录；新正文没有附件时不删除旧行 | `db/messages.ts` `setMessageBody` | 按 `part`（其次文件名）匹配旧行，保留 id / `local_path` / `cached_at`；空附件列表也删除旧行 |
| 6 | 复制到本地时 `copyAttachmentCache` 失败被忽略，新本地邮件附件永远未下载且无服务器副本可重下 | `sync/engine.ts` copyToLocalFolder / copyToServerFolder | 检查返回值；失败时删除新复制的消息行与缓存；copyToLocal 计为失败，copyToServer 仅删本地镜像行（APPEND 已成功） |

### P1（状态 / 一致性）

| # | 问题 | 位置 | 修复 |
| --- | --- | --- | --- |
| 7 | 「删除本地副本」只取消手动下载，正在跑的预取会把缓存写回来 | `attachments-export.ts`、`manager.ts` | `cancelAttachmentDownload(..., { allowPrefetch })`；删除走全来源取消，并在成功写盘前再检查取消标记 |
| 8 | 引擎停止 / 重连时下载任务不发终态，下载管理器里永远停在「下载中」；重试退避 sleep 期间无法取消 | `sync/attachment-download.ts`、`manager.ts` | 任务状态挂在 job 上（`canceled` / `abort` / `announced`）；`cancel()` 在任意阶段生效；引擎 `stop()` 调 `cancelAll()` 发 `canceled` 终态 |
| 9 | 附件页列表先按 DB 标记过滤再懒校验文件，已下载筛选里出现「未下载」行且 `total` 偏大 | `sync/manager.ts` `listAttachments` | 筛选为 `downloaded` / `missing` 时先对带标记的行做一轮文件校验并清理失效标记，再查页；校验 stat/access 并发上限 20 |
| 10 | 删除本地副本 / LRU 清缓存不发事件，其他视图（阅读器 chip）仍显示已下载 / 已保存 | `attachments-export.ts`、`sync/attachment-download.ts`、renderer | `AttachmentStateEvent.status` 增加 `"removed"`；删除与 LRU 清标记时广播；附件页与阅读器清除对应行/进度、忽略旧的 `cachedAt/localPath` |
| 11 | 「保存全部附件」部分失败时阅读器把全部 chip 标为已保存；全部失败与用户取消无法区分 | `attachments-export.ts`、`Reader.tsx` | 返回 `{ saved, failed, savedIds, dir }`；按 id 标记成功/失败；`saved=0 && failed>0` 走失败态 |
| 12 | 0 字节附件能写盘但 `cachedFile` 要求 `size > 0`，永远缓存不成功、反复下载 | `attachments.ts` `cachedFile` | `cachedFile` 只判断文件存在且为普通文件（`.part` 改名保证完整） |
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

## 4. 测试计划

- `db/attachments.test.ts`：`protectedMessageIds` 覆盖归档与本地文件夹；`setMessageBody` 保留 id / `local_path` / `cached_at`，无附件时清行。
- 现有 `attachment-tail.test.ts`、`attachment-status.test.ts` 保持通过；`attachment-status` 补 `removed` 分支。
- 手工验收：删除本地副本与预取并发、停止账户同步后的下载中筛选、外部删缓存后的已下载/未下载筛选、
  归档时缓存缺失的邮件被跳过而不是删服务器副本、保存全部部分失败的 chip 状态。

## 变更记录

| 日期 | 内容 |
| --- | --- |
| 2026-12-15 | 初版：附件系统全量审计与修复方案（P0 ×6 / P1 ×7 / P2 若干） |
