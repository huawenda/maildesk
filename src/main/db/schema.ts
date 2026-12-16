import type { DatabaseSync } from "node:sqlite"

/**
 * 同步事实（v18）的列与表。抽成常量是为了让「迁移」和「修复」共用同一份定义：
 * Electron 与 Tauri 分支共用过 %APPDATA%/maildesk/maildesk.db，Tauri 已把 user_version
 * 推到 19，Electron 的迁移循环会直接跳过 v18。`ensureSyncFactsSchema` 按列/表存在性补一次，
 * 保证两边共库时 Electron 也能正常启动。
 */
const SYNC_FACTS_COLUMNS: [table: string, column: string, decl: string][] = [
  ["folder", "highest_modseq", "TEXT"],
  ["folder", "sync_epoch", "INTEGER NOT NULL DEFAULT 0"],
  ["folder", "last_scan_kind", "TEXT"],
  ["folder", "last_scan_at", "INTEGER"],
  ["folder", "last_full_scan_at", "INTEGER"],
  ["folder", "server_snapshot", "TEXT"],
  ["folder", "caps_json", "TEXT"],
  ["folder", "last_error", "TEXT"],
  ["message", "modseq", "TEXT"],
  ["message", "sync_epoch", "INTEGER NOT NULL DEFAULT 0"]
]

const SYNC_FACTS_TABLES = `
  CREATE INDEX IF NOT EXISTS idx_message_epoch ON message(folder_id, sync_epoch);
  CREATE INDEX IF NOT EXISTS idx_message_claim ON message(folder_id, message_id);

  CREATE TABLE IF NOT EXISTS pending_flag (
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
  CREATE INDEX IF NOT EXISTS idx_pending_flag_account ON pending_flag(account_id);

  CREATE TABLE IF NOT EXISTS sync_pass (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id TEXT NOT NULL,
    folder_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    mode TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    finished_at INTEGER,
    result TEXT,
    error TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_sync_pass_account ON sync_pass(account_id, started_at DESC);
`

const SYNC_FACTS_MIGRATION = [
  ...SYNC_FACTS_COLUMNS.map(
    ([table, column, decl]) => `ALTER TABLE ${table} ADD COLUMN ${column} ${decl};`
  ),
  SYNC_FACTS_TABLES
].join("\n")

/**
 * 幂等的同步事实补丁：只补缺失的列/表，不碰 user_version。
 * 共库导致版本号领先时，靠它把 v18 的结构补上。
 */
export function ensureSyncFactsSchema(db: DatabaseSync): void {
  for (const [table, column, decl] of SYNC_FACTS_COLUMNS) {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name?: string }[]
    if (!columns.some((row) => row.name === column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${decl}`)
    }
  }
  db.exec(SYNC_FACTS_TABLES)
}

/**
 * 迁移列表，索引即 user_version。只追加，不改历史项：
 * 已发布版本的 schema 变更必须新增一条，旧库靠 PRAGMA user_version 依次升级。
 */
export const MIGRATIONS: string[] = [
  `
  CREATE TABLE account (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL,
    display_name TEXT,
    imap_host TEXT NOT NULL,
    imap_port INTEGER NOT NULL DEFAULT 993,
    security TEXT NOT NULL DEFAULT 'tls',
    username TEXT NOT NULL,
    accent TEXT,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE folder (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES account(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    name TEXT NOT NULL,
    delimiter TEXT,
    role TEXT,
    uid_validity INTEGER,
    uid_next INTEGER,
    last_synced_uid INTEGER DEFAULT 0,
    total_count INTEGER DEFAULT 0,
    unread_count INTEGER DEFAULT 0,
    sort_order INTEGER DEFAULT 0,
    UNIQUE(account_id, path)
  );

  CREATE TABLE message (
    id TEXT PRIMARY KEY,
    folder_id TEXT NOT NULL REFERENCES folder(id) ON DELETE CASCADE,
    uid INTEGER NOT NULL,
    message_id TEXT,
    subject TEXT,
    from_name TEXT,
    from_addr TEXT,
    to_json TEXT,
    cc_json TEXT,
    sent_at INTEGER,
    size INTEGER,
    flags_json TEXT,
    is_read INTEGER DEFAULT 0,
    is_flagged INTEGER DEFAULT 0,
    has_html INTEGER DEFAULT 0,
    has_attachments INTEGER DEFAULT 0,
    snippet TEXT,
    body_text TEXT,
    raw_path TEXT,
    UNIQUE(folder_id, uid)
  );
  CREATE INDEX idx_message_list ON message(folder_id, sent_at DESC);

  CREATE VIRTUAL TABLE message_fts USING fts5(
    subject, from_name, from_addr, body_text,
    content='message', content_rowid='rowid', tokenize='unicode61'
  );

  CREATE TRIGGER message_fts_ai AFTER INSERT ON message BEGIN
    INSERT INTO message_fts(rowid, subject, from_name, from_addr, body_text)
    VALUES (new.rowid, new.subject, new.from_name, new.from_addr, new.body_text);
  END;
  CREATE TRIGGER message_fts_ad AFTER DELETE ON message BEGIN
    INSERT INTO message_fts(message_fts, rowid, subject, from_name, from_addr, body_text)
    VALUES ('delete', old.rowid, old.subject, old.from_name, old.from_addr, old.body_text);
  END;
  CREATE TRIGGER message_fts_au AFTER UPDATE ON message BEGIN
    INSERT INTO message_fts(message_fts, rowid, subject, from_name, from_addr, body_text)
    VALUES ('delete', old.rowid, old.subject, old.from_name, old.from_addr, old.body_text);
    INSERT INTO message_fts(rowid, subject, from_name, from_addr, body_text)
    VALUES (new.rowid, new.subject, new.from_name, new.from_addr, new.body_text);
  END;

  CREATE TABLE attachment (
    id TEXT PRIMARY KEY,
    message_id TEXT NOT NULL REFERENCES message(id) ON DELETE CASCADE,
    filename TEXT,
    mime TEXT,
    size INTEGER,
    content_id TEXT,
    local_path TEXT
  );
  CREATE INDEX idx_attachment_message ON attachment(message_id);

  -- 密码密文单独存，不进 account 表（PRD FR-01.2）
  CREATE TABLE credential (
    account_id TEXT PRIMARY KEY REFERENCES account(id) ON DELETE CASCADE,
    scheme TEXT NOT NULL,
    secret BLOB NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE setting (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE INDEX idx_folder_account ON folder(account_id, sort_order);
  `,
  // v2：正文 HTML 单独一列，纯文本继续留在 body_text 供搜索与降级显示
  `
  ALTER TABLE message ADD COLUMN body_html TEXT;
  `,
  // v3：历史回溯游标。不能靠 MIN(uid) 推——服务端 UID 有空洞（删信后残留），
  // 空批次会让 MIN 原地不动，循环卡死。
  `
  ALTER TABLE folder ADD COLUMN backfill_uid INTEGER;
  `,
  // v4：\Archive 不再映射成系统「归档」（用户要求 QQ 的「存档」留在自建目录树里），
  // 把历史库里已写入的 archive 角色清掉，refresh 时才会按普通目录处理。
  `
  UPDATE folder SET role = NULL WHERE role = 'archive';
  `,
  // v5：旧版本解析正文时只下载前 512KB，附件尺寸因此记成残片长度（40MB 的附件显示 369KB）。
  // 清掉带附件邮件的正文缓存，下次点开按 BODYSTRUCTURE 重新解析，尺寸才会纠正。
  `
  DELETE FROM attachment;
  UPDATE message SET body_text = NULL, body_html = NULL WHERE has_attachments = 1;
  `,
  // v6：附件判定不再把正文内嵌图（cid / inline 图片）算成附件。
  // 已解析过的邮件里，附件行都带 content_id 的说明它们是内嵌图：把这些邮件的
  // has_attachments 清掉（回形针消失），其余邮件等点开时按新规则重新解析。
  `
  UPDATE message SET has_attachments = 0
  WHERE id IN (
    SELECT message_id FROM attachment
    GROUP BY message_id
    HAVING SUM(CASE WHEN content_id IS NULL THEN 0 ELSE 1 END) = COUNT(*)
  );
  DELETE FROM attachment WHERE content_id IS NOT NULL;
  `,
  // v7：记住附件的 BODYSTRUCTURE part 号，下载时不必再 fetchOne 一次结构
  `
  ALTER TABLE attachment ADD COLUMN part TEXT;
  `,
  // v8：文件夹可见 / 同步开关。历史数据默认全部启用，升级后不会突然少文件夹；
  // 新账户由 refreshFolders 决定默认值（系统文件夹开、自建文件夹关）。
  `
  ALTER TABLE folder ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1;
  `,
  // v9：正文内嵌 cid 图片改为同步时一并下载并转 data URL。旧正文里存的是 cid 占位，
  // 清空后由启动时的 bodyBackfillLoop 用新逻辑重新预下载。
  `
  UPDATE message SET body_text = NULL, body_html = NULL
  WHERE body_html LIKE '%cid:%';
  `,
  // v10：内嵌图上限从 2MB 提到 10MB。旧逻辑下超过 2MB（base64 编码尺寸）的图被整张跳过，
  // 纯图片邮件于是只剩 cid 占位、正文一片空白。清掉仍带 cid 引用的正文，让
  // bodyBackfillLoop 用新上限重新取一次；只为这类邮件付一次重下的代价。
  `
  UPDATE message SET body_text = NULL, body_html = NULL
  WHERE body_html LIKE '%cid:%';
  `,
  // v11：附件管理页需要在 SQL 里筛选下载状态。缓存目录是确定性的，但「文件是否还在」
  // 只有 fs 知道，所以记一个写入时间；LRU 清缓存与列表懒校验会把它清空。
  `
  ALTER TABLE attachment ADD COLUMN cached_at INTEGER;
  `,
  // v12：本地归档。归档时正文与附件先落本地，再删服务器副本；archived_at 非空的行
  // 不再参与对账删除，也不会再推已读/移动/删除（服务器上已经没有 UID）。
  `
  ALTER TABLE message ADD COLUMN archived_at INTEGER;
  CREATE INDEX idx_message_archived ON message(archived_at);
  `,
  // v13：MailDesk 本地账户。归档邮件移进「MailDesk」账户的本地文件夹（收件箱/已发送/自建），
  // 与 IMAP 账户彻底分开：listAccounts 只返回 kind='imap'，同步引擎永远不会碰它。
  `
  ALTER TABLE account ADD COLUMN kind TEXT NOT NULL DEFAULT 'imap';
  ALTER TABLE folder ADD COLUMN local INTEGER NOT NULL DEFAULT 0;
  INSERT INTO account (id, email, display_name, imap_host, imap_port, security, username, accent, created_at, kind)
  SELECT 'maildesk-local', 'MailDesk', 'MailDesk', 'local', 0, 'none', 'local', NULL, 0, 'local'
  WHERE NOT EXISTS (SELECT 1 FROM account WHERE id = 'maildesk-local');
  INSERT INTO folder (id, account_id, path, name, delimiter, role, uid_validity, uid_next,
    last_synced_uid, total_count, unread_count, sort_order, backfill_uid, enabled, local)
  SELECT 'local-inbox', 'maildesk-local', '/Inbox', '收件箱', '/', NULL, NULL, NULL, 0, 0, 0, 0, NULL, 1, 1
  WHERE NOT EXISTS (SELECT 1 FROM folder WHERE id = 'local-inbox');
  INSERT INTO folder (id, account_id, path, name, delimiter, role, uid_validity, uid_next,
    last_synced_uid, total_count, unread_count, sort_order, backfill_uid, enabled, local)
  SELECT 'local-sent', 'maildesk-local', '/Sent', '已发送', '/', NULL, NULL, NULL, 0, 0, 0, 1, NULL, 1, 1
  WHERE NOT EXISTS (SELECT 1 FROM folder WHERE id = 'local-sent');
  -- v12 阶段归档的邮件还留在原服务器文件夹里（临时实现）：统一搬进本地收件箱，
  -- UID 用 -(1e9+rowid) 避免与任何服务器 UID / 合成 UID 冲突
  UPDATE message SET folder_id = 'local-inbox', uid = -(1000000000 + rowid)
  WHERE archived_at IS NOT NULL
    AND folder_id NOT IN (SELECT id FROM folder WHERE local = 1);
  UPDATE folder SET
    total_count = (SELECT COUNT(*) FROM message m WHERE m.folder_id = folder.id),
    unread_count = (SELECT COUNT(*) FROM message m WHERE m.folder_id = folder.id AND m.is_read = 0)
  WHERE local = 1;
  `,
  // v14：MailDesk 本地「已删除」文件夹（回收站）。本地文件夹右键「清空文件夹…」把邮件移进这里
  // （可恢复），在「已删除」里删除 = 永久删除。role='trash' 让删除/复原逻辑识别它。
  `
  INSERT INTO folder (id, account_id, path, name, delimiter, role, uid_validity, uid_next,
    last_synced_uid, total_count, unread_count, sort_order, backfill_uid, enabled, local)
  SELECT 'local-trash', 'maildesk-local', '/Trash', '已删除', '/', 'trash', NULL, NULL, 0, 0, 0, 2, NULL, 1, 1
  WHERE NOT EXISTS (SELECT 1 FROM folder WHERE id = 'local-trash');
  `,
  // v15：修复 sort_order 膨胀。旧 upsertFolder 每次刷新都给自建文件夹叠加 50，长期同步后
  // 容器「其他文件夹」被顶到几千，拖拽排序后反而排到子文件夹后面。
  // 这里按账户把自建文件夹重排成紧凑的 0..n-1：父级目录（path 不含 /）排在同级子项之前，
  // 其余保持原有相对顺序（同值时按 path）。
  `
  UPDATE folder SET sort_order = (
    SELECT COUNT(*) FROM folder AS others
    WHERE others.role IS NULL
      AND others.account_id = folder.account_id
      AND (
        (instr(others.path, '/') > 0) < (instr(folder.path, '/') > 0)
        OR (
          (instr(others.path, '/') > 0) = (instr(folder.path, '/') > 0)
          AND (
            others.sort_order < folder.sort_order
            OR (others.sort_order = folder.sort_order AND others.path < folder.path)
          )
        )
      )
  )
  WHERE role IS NULL;
  `,
  // v16：v15 的关联子查询 UPDATE 在 SQLite 里会边读边改（同一张表），结果不确定、可能留下重复序号。
  // 改为先算好排名再回写：父级目录（path 不含 /）排最前，其余按原 sort_order、path 保持相对顺序。
  `
  CREATE TEMP TABLE _folder_order AS
  SELECT id,
         ROW_NUMBER() OVER (
           PARTITION BY account_id
           ORDER BY (instr(path, '/') > 0), sort_order, path
         ) - 1 AS ord
  FROM folder WHERE role IS NULL;
  UPDATE folder SET sort_order = (
    SELECT ord FROM _folder_order WHERE _folder_order.id = folder.id
  ) WHERE role IS NULL;
  DROP TABLE _folder_order;
  `,
  // v17：摘要被 CSS 污染（发件平台把 <style> 内容原样拼进 text/plain，列表里显示成
  // "body { color: ... }"）。这里只把带花括号的摘要置空，下一次同步的 repairSnippets()
  // 会用新版 toSnippet() 从已落库的 body_text / body_html 本地重算，不需要重新联网。
  `
  UPDATE message SET snippet = NULL
  WHERE snippet LIKE '%{%' AND snippet LIKE '%:%';
  `,
  // v18：同步事实持久化。重启后不再深度扫描、待推送已读不再丢、每轮同步有据可查。
  // 只加列/表，不改旧语义；关闭新同步路径时这些列会被忽略。
  // 列/表定义抽在 SYNC_FACTS_*，供 ensureSyncFactsSchema 在「共库导致版本领先」时补一次。
  SYNC_FACTS_MIGRATION,
  // v19：UIDVALIDITY 重建的 carry。重置前把非归档邮件的正文、已读/星标与附件元数据
  // 复制到 carry 表，重建扫描时按 RFC Message-ID 认领：复用旧 message.id，正文与附件
  // 缓存都不重下。认领后删 carry；回溯到底或超过 30 天清理未认领的。
  `
  CREATE TABLE message_carry (
    old_id TEXT PRIMARY KEY,
    folder_id TEXT NOT NULL REFERENCES folder(id) ON DELETE CASCADE,
    rfc_message_id TEXT NOT NULL,
    is_read INTEGER NOT NULL,
    is_flagged INTEGER NOT NULL,
    has_html INTEGER NOT NULL,
    has_attachments INTEGER NOT NULL,
    snippet TEXT,
    body_text TEXT,
    body_html TEXT,
    created_at INTEGER NOT NULL,
    UNIQUE(folder_id, rfc_message_id)
  );
  CREATE INDEX idx_message_carry_folder ON message_carry(folder_id);

  CREATE TABLE attachment_carry (
    id TEXT PRIMARY KEY,
    old_message_id TEXT NOT NULL REFERENCES message_carry(old_id) ON DELETE CASCADE,
    filename TEXT,
    mime TEXT,
    size INTEGER,
    content_id TEXT,
    local_path TEXT,
    part TEXT,
    cached_at INTEGER
  );
  CREATE INDEX idx_attachment_carry_message ON attachment_carry(old_message_id);
  `,
  // v20：无 UIDPLUS 服务器的移动保护。MOVE 拿不到 COPYUID 时先把本地行搬到目标
  // （负数合成 UID）并记一条 pending_move；对账在目标看到同一 RFC Message-ID 时
  // 回填真实 UID，移动失败（源箱还能看到它）则搬回去。正文/附件/已读都保留。
  `
  CREATE TABLE pending_move (
    message_id TEXT PRIMARY KEY REFERENCES message(id) ON DELETE CASCADE,
    from_folder_id TEXT NOT NULL,
    to_folder_id TEXT NOT NULL,
    rfc_message_id TEXT,
    old_uid INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX idx_pending_move_target ON pending_move(to_folder_id, rfc_message_id);
  CREATE INDEX idx_pending_move_source ON pending_move(from_folder_id, rfc_message_id);
  `,
  // v21：账户级历史回溯边界。添加账户向导第三步选择「最近 30/90/365 天」，
  // 只限制回溯（backfill）不再往前翻，已下载的邮件与收件箱首屏不受影响。
  `
  ALTER TABLE account ADD COLUMN sync_days INTEGER;
  `,
  // v22：首次同步的阶段进度。账户创建时写一行（connecting），每完成一个阶段推进；
  // 中途退出/断网后 `start()` 从该行续跑，ready 后保留作为历史（面板可显示用时）。
  // 账户删除级联删除。
  `
  CREATE TABLE first_sync (
    account_id TEXT PRIMARY KEY REFERENCES account(id) ON DELETE CASCADE,
    phase TEXT NOT NULL,
    folders_total INTEGER NOT NULL DEFAULT 0,
    folders_done INTEGER NOT NULL DEFAULT 0,
    messages_fetched INTEGER NOT NULL DEFAULT 0,
    scope_days INTEGER,
    started_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    completed_at INTEGER,
    error TEXT
  );
  `,
  // v23：首次同步可暂停。暂停后不再自动续跑，引擎保持停止；恢复时才重新 start()
  // 从当前阶段继续（游标与已下载数据都保留）。
  `
  ALTER TABLE first_sync ADD COLUMN paused INTEGER NOT NULL DEFAULT 0;
  `,
  // v24：正文实际字节数（HTML 优先，其次纯文本）。邮箱管理的占用统计原来对每封邮件
  // 读 body_html/body_text 的 BLOB 长度，几万封时是数百 MB 的同步读；改成写正文时维护这一列，
  // 统计只扫轻量列。历史行留 NULL，由后台维护链分批回填（统计暂按「整封 − 附件」估算）。
  `
  ALTER TABLE message ADD COLUMN body_bytes INTEGER;
  `,
  // v25：自动存档按账户区分落点。本地文件夹新增 archive_account_id 指向所属 IMAP 账户；
  // 旧版归档全部落在共享的 local-inbox，先给曾经跑过归档（规则 lastRunAt 非空）的账户
  // 补建账户归档文件夹；若只有一个这样的账户，把旧归档邮件整批迁过去（多账户混合时无法
  // 判定来源，旧邮件留在 local-inbox 作为历史，之后的新归档各自进对应账户文件夹）。
  `
ALTER TABLE folder ADD COLUMN archive_account_id TEXT;
INSERT INTO folder (id, account_id, path, name, delimiter, role, uid_validity, uid_next,
  last_synced_uid, total_count, unread_count, sort_order, backfill_uid, enabled, local, archive_account_id)
SELECT 'archive-' || a.id, 'maildesk-local', '/Archive/' || a.id, substr(a.email, 1, 60), '/', NULL, NULL, NULL,
  0, 0, 0, (SELECT COALESCE(MAX(sort_order), 1) + 1 FROM folder WHERE local = 1), NULL, 1, 1, a.id
FROM account a
JOIN setting s ON s.key = 'archive:' || a.id
WHERE a.kind = 'imap'
  AND json_valid(s.value)
  AND json_extract(s.value, '$.lastRunAt') IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM folder f WHERE f.local = 1 AND f.archive_account_id = a.id);
UPDATE message SET folder_id = (
  SELECT id FROM folder WHERE local = 1 AND archive_account_id IS NOT NULL LIMIT 1
)
WHERE archived_at IS NOT NULL
  AND folder_id = 'local-inbox'
  AND (SELECT COUNT(*) FROM folder WHERE local = 1 AND archive_account_id IS NOT NULL) = 1;
UPDATE folder SET
  total_count = (SELECT COUNT(*) FROM message m WHERE m.folder_id = folder.id),
  unread_count = (SELECT COUNT(*) FROM message m WHERE m.folder_id = folder.id AND m.is_read = 0)
WHERE local = 1;
  `,
  // v26：取消 MailDesk 本地账户的固定「收件箱 / 已发送」入口（2026-12-16 用户要求）。
  // 账户归档已按账户落到各自的归档文件夹，这两个固定文件夹不再有默认职责。
  // 若旧库里还有邮件（历史歧义归档或手动移入），先落到一个通用本地「归档」文件夹再删，
  // 不丢邮件；用户库中两者为空时不会创建该兜底文件夹。
  `
INSERT INTO folder (id, account_id, path, name, delimiter, role, uid_validity, uid_next,
  last_synced_uid, total_count, unread_count, sort_order, backfill_uid, enabled, local, archive_account_id)
SELECT 'local-archive', 'maildesk-local', '/Local/归档', '归档', '/', NULL, NULL, NULL,
  0, 0, 0, (SELECT COALESCE(MAX(sort_order), 1) + 1 FROM folder WHERE local = 1), NULL, 1, 1, NULL
WHERE EXISTS (SELECT 1 FROM message WHERE folder_id IN ('local-inbox', 'local-sent'))
  AND NOT EXISTS (SELECT 1 FROM folder WHERE id = 'local-archive');
UPDATE message SET folder_id = 'local-archive', uid = -(2000000000 + rowid)
WHERE folder_id IN ('local-inbox', 'local-sent')
  AND EXISTS (SELECT 1 FROM folder WHERE id = 'local-archive');
DELETE FROM folder WHERE id IN ('local-inbox', 'local-sent');
UPDATE folder SET
  total_count = (SELECT COUNT(*) FROM message m WHERE m.folder_id = folder.id),
  unread_count = (SELECT COUNT(*) FROM message m WHERE m.folder_id = folder.id AND m.is_read = 0)
WHERE local = 1;
  `
]
