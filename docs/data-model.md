# 数据模型与迁移（SQLite）

> 产品层要求（哪些数据必须本地、正文随同步落库、附件不进库）见 `docs/PRD.md` 7.4；
> 本文写实现：表与身份、事务、搜索、迁移纪律与删除级联。
> 改 schema 必须追加迁移，并同步本文「迁移记录」；只改代码不改文档视为未完成。

## 1. 存储与打开方式

- 文件：`<userData>/maildesk.db`，由 `src/main/db/index.ts` 的 `openDb(dir)` 打开。
- 驱动：Electron 内置 Node 的 `node:sqlite`（`DatabaseSync`），**不要引 better-sqlite3**。
- 打开时固定三件事：`journal_mode = WAL`、`foreign_keys = ON`、`busy_timeout = 5000`，然后跑迁移。
- 统一出口：`all()` / `get()` / `run()` 负责 `unknown` 断言，业务层不直接 prepare。
- **事务**：`transaction(fn)` 包 `BEGIN / COMMIT / ROLLBACK`，**不支持嵌套**（SQLite 不允许嵌套 BEGIN），
  只能在最外层调用。`saveIncoming` 与 `setMessageBody` 都已走事务，不要在里面再套一层。
- **语句缓存**：`all` / `get` / `run` 统一经模块级预编译语句缓存（上限 256 条，超限整体清空，避免动态 `IN (...)` 占位符无限增长）；`openDb` / `closeDb` 时清空缓存，避免跨连接复用已失效语句。

## 2. 表与职责

精确列定义以 `src/main/db/schema.ts` 的 `MIGRATIONS[0]` + 后续 `ALTER` 为准，这里只列职责与不变量。

| 表 | 职责 | 关键约束 |
| --- | --- | --- |
| `account` | 账户与 IMAP 参数 | 密码不在此表，见 `credential`；`sync_days`（迁移 v21）是历史回溯边界，`NULL` = 全部 |
| `folder` | 服务器文件夹 + 同步游标 | `UNIQUE(account_id, path)`；`uid_validity` / `uid_next` / `last_synced_uid` / `backfill_uid` / `enabled` |
| `message` | 邮件头 + 正文 | `UNIQUE(folder_id, uid)`；`body_text`（搜索 / 纯文本降级）、`body_html`（原始 HTML）、`body_bytes`（迁移 v24，正文实际字节数，邮箱管理占用统计用） |
| `message_fts` | FTS5 全文索引 | external content，`content='message'`，随 `message` 增删改由触发器同步 |
| `attachment` | 附件元数据 | 二进制不进库；`part` 记 BODYSTRUCTURE part 号；`local_path` 是用户保存后的副本 |
| `credential` | 凭据密文 | 优先 `safeStorage`（Windows DPAPI）加密；加密不可用时降级为明文，并在 `scheme` 标 `plain` |
| `setting` | key/value JSON | 替代 electron-store |
| `pending_flag` | 待推送的已读/未读队列（迁移 v18） | 主键 `(folder_id, uid)`；重启后继续推送，不依赖内存 `Map` |
| `sync_pass` | 每轮同步的只读摘要（迁移 v18） | 只做诊断；每账户保留最近 300 条，不影响邮件数据 |
| `message_carry` | UIDVALIDITY 重建的临时状态（迁移 v19） | 按 `(folder_id, rfc_message_id)` 唯一；存正文/已读/星标，认领后删除，30 天兜底清理 |
| `attachment_carry` | 重建期间的附件元数据（迁移 v19） | 主键 `id` 与 `attachment` 一致；`old_message_id` 级联到 `message_carry` |
| `pending_move` | 无 UIDPLUS 的移动保护（迁移 v20） | 主键 `message_id`，级联删除；记录源/目标文件夹与 RFC Message-ID，对账认领/回滚后删除 |
| `first_sync` | 首次同步的阶段进度（迁移 v22 / v23） | 主键 `account_id`，级联删除；`phase` / `folders_total` / `folders_done` / `messages_fetched` / `scope_days` / `completed_at` / `error` / `paused`；ready 后保留作历史 |

`message.raw_path` 是早期 `.eml` 落盘的预留列，当前没有读写方；保留是为了避免为删列重建表，
新代码不要依赖它。

## 3. 身份与唯一性

- `account` / `message` / `attachment` 的主键是 `randomUUID()`；`folder` 首次创建时生成 UUID，
  之后按 `(account_id, path)` 复用已有 id（`folder-refresh.ts`），**不能用服务器 path 当主键**。
- 邮件身份是 **`(folder_id, uid)`**，不是 `Message-ID`：同一封信在不同文件夹是两条记录。
- `saveIncoming` 用 `ON CONFLICT(folder_id, uid) DO UPDATE` 更新头与 flags，
  **不覆盖已落库的正文**；`snippet` 用 `COALESCE(message.snippet, excluded.snippet)`，已有摘要不被空值冲掉。
- 服务器上移动邮件时 `moveMessageRow` 只改 `folder_id` / `uid`，**保留本地 `id`**，
  正文、已读、置顶、附件元数据都跟着走。
- UIDVALIDITY 变化时整个文件夹重同步（见 `docs/sync.md` §10），不要试图复用旧 UID。

## 4. 正文与附件

- 正文在同步阶段解析后一次写入：`body_text` 供搜索与纯文本渲染，`body_html` 是**未净化**的原始 HTML，
  渲染前必须过 `HtmlBody` 的 DOMPurify/CSP（见 `docs/rendering.md`）。
- `has_html` / `has_attachments` 是列表用的冗余标记；内嵌 cid 图片**不算附件**（迁移 v6）。
- 实现分层（2026-12-19）：`db/messages.ts` 保留消息/文件夹行的读写、移动、删除、归档与占用统计；正文与附件元数据写入、正文缺口/摘要回填补齐在 `db/message-body.ts`；搜索 SQL 在 `db/search.ts`；行类型与摘要列映射在 `db/message-rows.ts`（`SUMMARY_COLUMNS` / `toSummary` / `toAttachment`，列表与搜索共用）。
- `setMessageBody` 在同一个事务里更新正文并重建 `attachment` 元数据：按 `part`（其次文件名）匹配旧行，
  保留其 `id`、`local_path`、`cached_at`（正文重取不会把已下载附件变成未下载）；新正文没有附件时同样清掉旧行；
  `attachments` 为空时只更新正文；旧附件行保留（同步路径不会出现「正文有附件却传空数组」的组合）。
- 附件二进制不落库：`attachments.ts` 把下载结果写到
  `<userData>/attachments/<messageId>/<attachmentId>/<文件名>`，库里只记 `local_path`；
  缓存清理、1GB LRU、预取与取消见 `docs/sync.md` §7.1 / §13，不要在本文重复实现细节。
- `attachment.cached_at`（迁移 v11）只记「缓存文件写入时间」，用于附件管理页筛选；文件是否真的还在
  由列表查询时 `cachedFile()` 校验，LRU 删除与懒校验都会把它清空。`local_path` 仍是用户另存的路径，
  两者是两份文件，不要混用。
- `message.archived_at`（迁移 v12）非空表示**本地归档**：服务器副本已删除，本地正文与附件是唯一一份。
- `folder.archive_account_id`（迁移 v25，仅 `local=1`）：该本地文件夹是哪个 IMAP 账户的专属归档文件夹（自动存档落点）。显示名=账户邮箱，重名时加后缀；映射按 id 不依赖显示名；删除账户时置 NULL，文件夹与归档邮件保留。
  归档行不参与对账删除（服务器上本来就没有对应 UID），其附件缓存也不参与 1GB LRU；同样受保护的还有
  `folder.local = 1` 的本地文件夹邮件（见 `attachments.ts` prune 与 `db/messages.ts` 的 `protectedMessageIds`，
  保护查询失败时整轮放弃）。归档规则本身存在 `setting` 表（key `archive:<accountId>`），不是新表。
- 迁移 v13 增加 `account.kind` 与 `folder.local`：`maildesk-local` 是 `kind='local'` 的隐藏账户，
  它的文件夹 `local=1`，归档邮件搬进来后 `folder_id` 指向本地收件箱。`listAccounts` 只返回 `kind='imap'`，
  ☰ / 设置 / 同步引擎都看不到本地账户；本地文件夹也不参与 `refreshFolders` 的服务器清单对比。
- 新邮件附件预取的待办队列不建新表，按账户存 `setting` 表（key `attachmentPrefetch:<accountId>`，JSON 数组，元素 `{ messageId, addedAt, attempts, nextAttemptAt, skipped, skipAttachmentIds? }`），见 `db/attachment-prefetch.ts`；`skipAttachmentIds` 是用户手动删除过本地副本的附件（自动预取不再下载）；全部成功后删除该 key。
- 迁移 v14 增加本地回收站 `local-trash`（`role='trash'`）：本地文件夹的「清空文件夹…」与非永久删除都把邮件移进这里
  （可复原），在「已删除」里删除才是永久删库。`listLocalFolders` 先按 `archive_account_id IS NOT NULL` 把账户归档文件夹排最前，再用 `CASE WHEN role='trash' THEN 1 ELSE 0 END` 保证已删除恒排本地分组最后；已删除禁止重命名/删除；账户归档文件夹禁止重命名但允许删除（二次确认，删除后下次归档或复原按需重建空文件夹）。迁移 v26 已删除旧固定「收件箱 / 已发送」。
- 内嵌 cid 图在同步时转成 data URL 写进 `body_html`（迁移 v9 / v10）；仍带 `cid:` 的正文说明是旧缓存，
  由启动时的 `bodyBackfillLoop` 重取。

## 5. 搜索

- 默认（无 `scope`）：`message_fts MATCH ?`，查询串按字面量加引号（`toFtsQuery`），`ORDER BY rank`，默认 limit 50。
- 指定 `scope`：改用 `LIKE '%…%'` 子串匹配。原因：FTS5 的 `unicode61` 把整段中文当成一个 token，
  「信用管家」搜不到「每日信用管家」；范围搜索本来就要求字面量命中。
  `%`、`_`、`\` 必须转义并带 `ESCAPE '\'`，否则用户搜「50%」会变成通配。
- 收件人范围同时匹配 `to_json` 与 `cc_json`；发件人匹配 `from_name` + `from_addr`。
- 搜索实现位于 `src/main/db/search.ts`（`searchMessages` / `countSearchMessages` / `buildSearchPlan`），列表与搜索共用 `src/main/db/message-rows.ts` 的摘要列。
- **列表与搜索只用摘要列**（`SUMMARY_COLUMNS`，2026-11-29）：`SELECT *` 会把 `body_html`（上限 24MB）
  一起读出来再丢掉，整箱邮件时切文件夹会明显变慢；两处 SQL 都必须用这份列清单，新增摘要字段时同步加进去。
- FTS 靠三个触发器维护：`message_fts_ai` / `message_fts_ad` / `message_fts_au`。
  删除邮件时走 `DELETE FROM message`，让 `ad` 触发器把索引项一起删掉；
  **不要**用 `DELETE FROM message_fts` 手工清，也不要绕过触发器批量改 `message`。

## 6. 迁移纪律

- `PRAGMA user_version` 就是迁移下标：`MIGRATIONS` 数组的第 N 项把库从 N 升到 N+1。
- **只追加，不改历史项**：已发布过的迁移即使写错也只能再补一条修正迁移。
- 每条迁移单独 `BEGIN / COMMIT`，版本号在同一个事务里写；失败时整体回滚，下次启动重试。
- 数据修正型迁移（v5 / v6 / v9 / v10）会主动清掉旧缓存，让后台重新解析；
  写这类迁移时要说明「清什么、为什么、代价多大」。
- 改完 schema 至少跑 `npm test`（`migrations.test.ts` 会比对 `user_version` 与 `MIGRATIONS.length`，
  并检查 FTS 触发器存在），再跑 `npm run typecheck`。
- **`user_version` 领先于本分支时**（Electron/Tauri 曾共库，Tauri 到 19、Electron 到 18）：
  `openDb` 会打印 `[db] schema ahead of this build`，用 `ensureSyncFactsSchema()` 按列/表存在性补 v18，
  然后把 `user_version` **对齐到本分支迁移数**（否则以后每次新增迁移都会被跳过）。
  这个对齐只在 Tauri 已改用独立目录（`%APPDATA%\maildesk-tauri`）后成立；
  如果两边还在共库，不要对齐/改小版本，否则 Tauri 会重跑它的 v18/v19。长期做法仍是分开数据目录或统一迁移链。

## 7. 删除与级联

- `account` 删除（`removeAccount`，单独在 `db/account-remove.ts`，不 import electron 以便单测）：
  只允许 `kind = 'imap'`；**先按 800 封一批显式删 `message` 并让出事件循环**（大账户一次级联 +
  FTS 触发器会把主进程卡住），再删 `folder`（级联 pending_flag / carry）与 `account`
  （级联 credential / first_sync）；`message` 的 `AFTER DELETE` 触发器同步清 FTS。
  没有外键的残留由它一并清：`sync_pass`、`setting` 的 `archive:<accountId>` 与
  `folderCountModes` 里属于该账户的文件夹。库外的附件缓存由 IPC 层删完后 `dropMessageCaches()`。
  **`maildesk-local` 本地账户不允许删**（归档副本不在服务器上）。
- `folder` 删除走 `deleteFolder`：**先显式 `DELETE FROM message`，再删 folder**，
  保证每封邮件都触发 FTS 清理；不要改成只靠外键级联。
- `deleteMessages` 只删 `message`，附件行由外键级联清掉；附件**磁盘缓存**不归数据库管，
  由同步层按 `messageIdsInFolder()` / `messageIdsInAccount()` 取 id 后 `dropMessageCaches(ids)`。
- 删除文件夹 / 账户 / 邮件后，若 UI 仍能搜到已删内容，先查 FTS 触发器与缓存目录，
  不要先怀疑 UI 过滤。

## 8. 迁移记录

| 版本 | 变更 |
| --- | --- |
| v1 | 初始 schema：account / folder / message / FTS5 / attachment / credential / setting |
| v2 | `message.body_html` 单独一列，`body_text` 留给搜索与纯文本降级 |
| v3 | `folder.backfill_uid`：历史回溯游标（服务端 UID 有空洞，不能靠 `MIN(uid)` 推） |
| v4 | `\Archive` 不再映射为系统「归档」，清掉历史 `archive` 角色 |
| v5 | 附件尺寸修正：清掉带附件邮件的正文缓存，下次按 BODYSTRUCTURE 重新解析 |
| v6 | 内嵌图（cid / inline）不再算附件，清掉只含内嵌图的 `has_attachments` |
| v7 | `attachment.part`：记住 BODYSTRUCTURE part 号，下载不再二次取结构 |
| v8 | `folder.enabled`：文件夹可见 / 同步开关，历史数据默认全开 |
| v9 | 内嵌 cid 图改为同步时下载并转 data URL，清掉仍带 `cid:` 的正文 |
| v10 | 内嵌图上限 2MB → 10MB，清掉仍带 `cid:` 的正文让后台重取 |
| v11 | `attachment.cached_at`：缓存落盘时间，附件管理页据此筛选已下载；LRU 与懒校验清空 |
| v12 | `message.archived_at`：本地归档时间。归档=正文与附件先落本地、再删服务器副本；非空的行不参与对账删除，附件缓存不参与 LRU。`idx_message_archived` 支撑候选查询 |
| v13 | `account.kind`（`imap` / `local`）与 `folder.local`：建隐藏的 MailDesk 本地账户 `maildesk-local`，固定收件箱 / 已发送两个本地文件夹；归档邮件搬进本地收件箱，本地文件夹不参与同步与对账 |
| v14 | 本地回收站：新增固定本地文件夹 `local-trash`（「已删除」，`role='trash'`）。本地文件夹的清空与非永久删除把邮件移进这里，永久删除才删行 |
| v15 | 修复 `folder.sort_order` 膨胀：旧 `upsertFolder` 每次刷新给自建文件夹叠加 50，长期同步后容器「其他文件夹」被顶到几千、拖拽排序后排到子文件夹后面。按账户把 `role IS NULL` 的文件夹重排成紧凑的 0..n-1 |
| v16 | v15 的关联子查询 UPDATE 在 SQLite 里会边读边改同一张表，结果不确定（可能留下重复序号）。改为先用窗口函数算好排名写进临时表，再回写 `sort_order`：父级目录排最前，其余按原 `sort_order` / `path` 保持相对顺序 |
| v17 | 无 schema 变更：把被 CSS 污染的摘要（发件平台把 `<style>` 内容拼进 `text/plain`，摘要变成 `body { color: … }`）置为 NULL；下一次同步的 `repairSnippets()` 用新版 `toSnippet()` 从 `body_text` / `body_html` 本地重算，不重新联网 |
| v18 | 同步事实持久化：`folder.highest_modseq` / `sync_epoch` / `last_scan_kind` / `last_scan_at` / `last_full_scan_at` / `server_snapshot` / `caps_json` / `last_error`；`message.modseq` / `sync_epoch` 与两个索引；新表 `pending_flag`（待推送已读，重启续推）与 `sync_pass`（每轮同步摘要，保留最近 300 条）。只加列/表，旧库升级不丢数据；P1 只落事实，QRESYNC/epoch 的读取在 P2/P3 接入。列/表定义抽在 `SYNC_FACTS_*`，`ensureSyncFactsSchema()` 在 `user_version` 领先（Electron/Tauri 曾共库）时按存在性补一次；随后把版本对齐到本分支迁移数 |
| v19 | UIDVALIDITY 重建 carry：新表 `message_carry`（旧 id、RFC Message-ID、已读/星标、正文、摘要）与 `attachment_carry`（与 `attachment` 同构的元数据副本）。重置前在删除事务里复制，重建时按 RFC Message-ID 认领并复用旧 `message.id`，附件缓存路径不变；认领后删除，回溯到底或 30 天后清理未认领的 |
| v20 | 无 UIDPLUS 的移动保护：新表 `pending_move`（`message_id` 主键、源/目标文件夹、RFC Message-ID、旧 UID、attempts）。MOVE 无 COPYUID 时本地行先搬到目标（负数合成 UID）并记 pending；目标对账看到同一 Message-ID 回填真实 UID，源箱还能看到则搬回。正文/附件/已读态保留 |
| — | 2026-11-29 | 无 schema 变更：`listMessages` / `searchMessages` 改用 `SUMMARY_COLUMNS` 只取摘要列，不再 `SELECT *` 读整段 `body_html`（切文件夹提速） |
| — | 2026-12-19 | 无 schema 变更：拆分数据层实现文件——`messages.ts`（行读写/移动/删除/归档/占用）、`message-body.ts`（正文写入与附件元数据重建、正文缺口/摘要查询）、`message-rows.ts`（行类型与摘要映射）、`search.ts`（搜索 SQL）；行为与 SQL 语义不变 |
| — | 2026-12-04 | 无 schema 变更：`folderUsage`（邮箱管理）体积口径改为「邮件本体 + 附件」——`LEFT JOIN` 聚合每封邮件的 `attachment.size`（`size IS NOT NULL`）后与本体字节相加；本体口径不变（有缓存正文取 `body_html` / `body_text` 的 UTF-8 字节，无缓存按 `RFC822.SIZE − 附件` 估算） |
| v21 | 账户级历史回溯边界：`account.sync_days INTEGER`（`NULL` = 全部）。添加账户向导第三步写入，只限制 backfill 继续往前翻的边界，收件箱首屏与增量同步不受影响；不回删已下载邮件。 |
| v22 | 首次同步阶段进度：新表 `first_sync`（`account_id` 主键、`phase`、`folders_total/done`、`messages_fetched`、`scope_days`、`started_at/updated_at/completed_at`、`error`）。账户创建时写一行 `connecting`，每完成一个阶段推进；中途退出/断网后 `engine.start()` 从该行续跑。`ready` 后保留作历史，普通增量不再读；账户删除级联清理。 |
| — | 2026-12-14 | 无 schema 变更：账户删除改为分批删邮件（每批 800 + 让出事件循环）、只允许删 `kind='imap'`、一并清理 `sync_pass` / `archive:<id>` / `folderCountModes` 残留；逻辑拆到 `db/account-remove.ts` 以便单测 |
| v23 | 首次同步可暂停：`first_sync.paused INTEGER NOT NULL DEFAULT 0`。暂停后引擎停止、不自动续跑；恢复时清标记并重新启动引擎，从 `phase` 继续。 |
| v25 | 自动存档按账户区分：`folder.archive_account_id TEXT`（本地归档文件夹归属的 IMAP 账户 id）。迁移为曾跑过归档（`archive:<id>` 规则 `lastRunAt` 非空）的账户补建 `/Archive/<accountId>` 文件夹（名称=邮箱），若仅有一个这样的账户则把旧 `local-inbox` 里的归档邮件迁入；刷新所有本地文件夹计数。 |
| v26 | 删除 MailDesk 本地固定「收件箱 / 已发送」：若有残留邮件先移入通用本地文件夹 `local-archive`（「归档」），再删除 `local-inbox` / `local-sent`；刷新本地文件夹计数。 |
| v24 | 正文字节数缓存：`message.body_bytes INTEGER`（HTML 优先、其次纯文本）。写正文时维护；迁移前的老行留 NULL，由同步引擎的后台维护链每次取 50 封分批回填。邮箱管理的 `folderUsage` 改为 `SUM(COALESCE(body_bytes, 整封−附件) + 附件)`，不再逐封读取正文 BLOB。 |
