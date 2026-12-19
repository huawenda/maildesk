export interface AppInfo {
  version: string
  electron: string
  platform: string
}

export type Density = "compact" | "standard"
export type Security = "tls" | "starttls" | "tls-insecure" | "starttls-insecure" | "none"
export type FolderRole = "inbox" | "sent" | "drafts" | "trash" | "junk" | "archive" | null

/** 归一化错误码，UI 只展示这张表里的值（PRD 7.6）。 */
export type ErrCode =
  | "bad-request"
  | "network"
  | "tls"
  | "auth"
  | "unsupported"
  | "not-found"
  | "db"
  | "internal"

export interface Account {
  id: string
  email: string
  displayName: string | null
  imapHost: string
  imapPort: number
  security: Security
  username: string
  accent: string | null
  createdAt: number
  /** 历史回溯边界（天）；null / 0 = 全部。只影响回溯，不影响收件箱首屏。 */
  syncDays: number | null
}

/** 密码只进不出：`create`/`test` 收它，任何返回值都不含它。 */
export interface AccountInput {
  email: string
  displayName?: string
  imapHost: string
  imapPort: number
  security: Security
  username: string
  password: string
  accent?: string
  /** 首次同步范围（天）；null / 0 = 全部 */
  syncDays?: number | null
}

/** 保存账户时可以带回向导里确认过的文件夹选择（保存前发现的结果由主进程缓存）。 */
export interface AccountCreateInput extends AccountInput {
  /** 首次启用的文件夹 path；缺省时系统文件夹（带 role）默认启用 */
  enabledPaths?: string[]
}

/** 「保存前发现」返回的一个服务器文件夹（不落库，只用于向导展示）。 */
export interface DiscoveredFolder {
  path: string
  name: string
  role: FolderRole
  specialUse?: string
  delimiter: string | null
  /** 服务器 STATUS 的邮件数；拿不到为 0 */
  messages: number
  unseen: number
  selectable: boolean
}

export type DiscoveryResult =
  | { ok: true; folders: DiscoveredFolder[]; totalMessages: number }
  | { ok: false; code: ErrCode; message: string }

export interface Folder {
  id: string
  accountId: string
  path: string
  name: string
  delimiter: string | null
  role: FolderRole
  uidValidity: number | null
  uidNext: number | null
  lastSyncedUid: number
  totalCount: number
  unreadCount: number
  sortOrder: number
  /** 历史回溯游标：下一批从哪里往前翻，null 表示还没开始过；< 1 表示已经翻到最底。 */
  backfillUid: number | null
  /** 是否在侧栏显示并参与同步（由「选择文件夹」决定） */
  enabled: boolean
  /** MailDesk 本地文件夹：不属于任何 IMAP 服务器，永不参与同步 */
  local: boolean
  /** 仅本地归档文件夹有值：归属的 IMAP 账户 id（自动存档的写入目标，按账户区分；账户删除后清空） */
  archiveAccountId?: string | null
}

/** 邮箱管理页的一个统计行：本地邮件数 + 正文体积（不含附件二进制） */
export interface FolderUsage {
  folderId: string
  count: number
  /** 正文字节数；正文未缓存时按「整封 − 附件」估算 */
  bytes: number
}

export interface Address {
  name: string
  address: string
}

/** 下载管理器里的一条记录（会话内保留；自动预取只保留进行中，手动下载保留最近 20 条） */
export interface DownloadTask {
  attachmentId: string
  messageId: string
  filename: string
  status: "queued" | "prefetching" | "downloading" | "done" | "error" | "canceled"
  /** 自动预取还是用户手动保存/打开/下载 */
  source: "manual" | "prefetch"
  loaded: number
  total: number | null
  startedAt: number
  finishedAt: number | null
  /** 落盘位置（保存或打开后才有），用于「打开文件夹」 */
  path: string | null
  /** 失败原因（人话/原始错误） */
  error?: string
}

/** 附件下载进度（主进程 → 渲染层，用于 chip 上的百分比） */
export interface AttachmentProgress {
  attachmentId: string
  loaded: number
  /** 解码后的总字节数，拿不到时为 null */
  total: number | null
  /** 自动预取（收到新邮件）还是用户手动下载；不传视为 manual */
  source?: "manual" | "prefetch"
}

/** 附件管理页的一行（附件 + 所属邮件 + 文件夹/账户） */
export interface AttachmentListItem {
  id: string
  messageId: string
  filename: string | null
  mime: string | null
  size: number | null
  subject: string | null
  fromName: string | null
  fromAddr: string | null
  sentAt: number | null
  folderId: string
  folderName: string
  folderRole: string | null
  /** 是否 MailDesk 本地文件夹（local=1）：展示时加「MailDesk · 」前缀，避免与服务器同名文件夹混淆 */
  folderLocal: boolean
  accountId: string
  accountEmail: string
  /** 缓存文件写入时间；null = 未缓存 */
  cachedAt: number | null
  /** 用户保存/另存为的路径 */
  localPath: string | null
  /** 能否删除本地副本：本地账户与已归档邮件的附件只有这一份，删了就没了 */
  removable: boolean
  /** 持久化待预取队列里的状态：等待重试 / 因超过大小上限跳过；null = 未排队 */
  prefetchState?: AttachmentPrefetchState | null
}

/** 待预取队列对附件的可见状态（附件管理页用来区分「等待重试 / 已跳过」与普通未下载） */
export type AttachmentPrefetchState = "retrying" | "skipped"

export type AttachmentListStatus = "all" | "downloaded" | "downloading" | "missing"

export interface AttachmentListQuery {
  q?: string
  status?: AttachmentListStatus
  accountId?: string
  /** 只列某个文件夹的附件（附件页的文件夹筛选） */
  folderId?: string
  offset: number
  limit: number
  sort?: "time" | "size" | "name"
  direction?: "asc" | "desc"
}

/** 附件状态变化（主进程 → 渲染层）：预取/下载开始与结束；三处 UI 共用同一口径 */
export interface AttachmentStateEvent {
  attachmentId: string
  messageId: string
  /** removed = 本地副本被删除 / 被 LRU 清掉，持久状态回到「未下载」 */
  status: "prefetching" | "downloading" | "cached" | "error" | "canceled" | "removed"
  /** 自动预取还是用户手动下载 */
  source: "manual" | "prefetch"
  /** 已缓存/已保存时的路径，供行内直接展示 */
  path?: string
  /** 失败原因（status = error） */
  error?: string
}

/** 批量操作的一项：附件管理页每次只传已加载行，最多 1000 项（zod 校验） */
export interface AttachmentBatchItem {
  messageId: string
  attachmentId: string
}

export type AttachmentBatchKind = "download" | "save" | "remove"

/** 批量任务进行中的状态（主进程 → 渲染层，`attachments:batch`） */
export interface AttachmentBatchState {
  id: string
  kind: AttachmentBatchKind
  status: "running" | "done" | "canceled"
  total: number
  done: number
  failed: number
  skipped: number
}

/** 批量任务结束后的汇总（IPC 返回值；save 取消目录选择时 batchId 为 null） */
export interface AttachmentBatchSummary {
  batchId: string | null
  kind: AttachmentBatchKind
  status: "done" | "canceled"
  total: number
  done: number
  failed: number
  skipped: number
  failedIds: string[]
  skippedIds: string[]
  dir?: string
  /** 启动失败（如已有任务在进行）时返回，不抛 IPC 错误 */
  error?: string
}

export interface Attachment {
  id: string
  messageId: string
  filename: string | null
  mime: string | null
  size: number | null
  contentId: string | null
  localPath: string | null
  /** 缓存文件写入时间；null = 未缓存。正文 chips 用它显示「已下载」 */
  cachedAt: number | null
  /** BODYSTRUCTURE 的 part 号（如 "1.2"），保存/预览时直接按它下载，省掉一次结构查询 */
  part: string | null
}

export interface MessageSummary {
  id: string
  folderId: string
  uid: number
  messageId: string | null
  subject: string | null
  fromName: string | null
  fromAddr: string | null
  to: Address[]
  cc: Address[]
  sentAt: number | null
  size: number | null
  isRead: boolean
  isFlagged: boolean
  hasHtml: boolean
  hasAttachments: boolean
  snippet: string | null
  labels?: string[]
  /** 本地归档时间：非空表示服务器副本已删除，仅本机保留 */
  archivedAt?: number | null
}

export interface MessageDetail extends MessageSummary {
  bodyText: string | null
  /** 原始 HTML（未净化）；渲染前一律过 DOMPurify 并按设置拦截远程资源 */
  bodyHtml: string | null
  attachments: Attachment[]
}

/** 附件保存结果：用户取消时 saved=false 且没有 error。 */
export type AttachmentSaveResult = { saved: boolean; path?: string; error?: string }

/** 图片附件内联预览：失败时 error 用 ErrCode 前缀，超大图返回 too-large。 */
export type AttachmentPreviewResult =
  | { ok: true; dataUrl: string; mime: string; name: string }
  | { ok: false; error: string }

export interface SearchOptions {
  folderId?: string
  accountId?: string
  limit?: number
  /** 搜索范围：from = 发件人，to = 收件人/抄送，subject = 标题，body = 正文；不传则全字段 FTS */
  scope?: "all" | "from" | "to" | "subject" | "body"
}

export type ThemeName =
  | "default"
  | "mist"
  | "warm"
  | "mono"
  | "graphite"
  | "linear"
  | "raycast"
  | "mono-dark"


export interface Settings {
  density: Density
  sidebarCollapsed: boolean
  /** 正文字号（px），13–16 */
  fontSize: number
  /** 首次同步每个文件夹拉取的封数（首屏窗口，不对外暴露） */
  pageSize: number
  /** 是否默认放行邮件里的远程图片 */
  remoteImages: boolean
  /** 选中邮件停留 1.5 秒后是否自动标为已读（默认开启） */
  autoRead: boolean
  /** 界面主题：浅色组 default = 冷灰浅色、mist = 雾青、warm = 纯白（Apple 系）、mono = 黑白（Vercel 系）；
   *  深色组 graphite = 深色外壳、linear = Linear 系、raycast = Raycast 系、mono-dark = 黑白深色（Vercel 系） */
  theme: ThemeName
  /** 深色主题下是否对白底 HTML 邮件套深色滤镜（默认关闭，实验性） */
  darkHtmlBody: boolean
  /** 标准视图是否显示第三行摘要（默认两行） */
  standardThreeLines: boolean
  /** 标准视图是否显示日期分组组头（紧凑始终分组） */
  groupHeadersNonCompact: boolean
  /** 组头条是否滚动吸顶 */
  stickyGroupHeaders: boolean
  /** 标准视图的列表日期后是否补 HH:mm（紧凑始终带时间） */
  showTimeNonCompact: boolean
  /** 每个文件夹单独设置的角标口径（未读数 / 邮件总数）；没有记录时按未读数 */
  folderCountModes: Record<string, "unread" | "total">
  /** 点窗口关闭键时最小化到托盘，而不是退出应用 */
  closeToTray: boolean
  /** 窗口使用系统圆角（Windows 11 生效；只读于建窗时，改动需重启窗口） */
  windowRoundedCorners: boolean
  /** 阅读器「适配宽度」：宽邮件按阅读区宽度整体等比缩小（默认关闭，保持原版式） */
  fitWidth: boolean
  /** 打开邮件后是否在后台静默预下载附件（默认开启，点保存时不用等） */
  attachmentPrefetch: boolean
  /** 预下载单个附件的上限（MB）；0 表示不限制（服务器单附件最大 40 MB） */
  attachmentPrefetchMaxMb: number
  /** 正文下载并发连接数（1–6，默认 5）；服务器限制会话时调低 */
  bodyConcurrency: number
  /** 正文预下载范围（天）；0 = 全部，更早的邮件点开时再取 */
  bodyPrefetchDays: number
}

export type TestResult =
  | { ok: true; message?: string; folders?: number }
  | { ok: false; code: ErrCode; message: string }

export type SyncState =
  | "disconnected"
  | "connecting"
  | "selecting"
  | "fetching"
  | "idling"
  | "error"

export interface SyncStatus {
  state: SyncState
  accountId?: string
  folder?: string
  lastSyncAt?: number
  error?: string
  /** 本轮同步开始的时刻（界面用来显示耗时；刷新页面后也能恢复） */
  startedAt?: number
  /** 当前文件夹的下载进度快照，供晚于同步启动的界面初始化 */
  progress?: { folder: string; fetched: number; total: number }
  /** 正文预下载进度快照 */
  bodies?: { done: number; total: number }
  /** 首次同步进度；没有记录或已 ready 时为空 */
  firstSync?: FirstSyncSnapshot | null
}

/** 首次同步的阶段（持久化在 `first_sync.phase`）。 */
export type FirstSyncPhase =
  | "connecting"
  | "discovering"
  | "inbox"
  | "folders"
  | "backfill"
  | "ready"
  | "error"

/** 首次同步的持久化进度（迁移 v22）。`ready` 后保留一行作为历史。 */
export interface FirstSyncSnapshot {
  accountId: string
  phase: FirstSyncPhase
  foldersTotal: number
  foldersDone: number
  messagesFetched: number
  /** 向导第三步的范围（天）；null = 全部 */
  scopeDays: number | null
  startedAt: number
  updatedAt: number
  completedAt: number | null
  /** 最近一次失败原因（可重试时保留，便于卡片显示下一步） */
  error: string | null
  /** 用户暂停了首次同步：引擎停止，恢复前不会自动续跑 */
  paused: boolean
  /** 补全历史阶段的真实回溯进度（已落库头部封数 / 目标总封数，跨全部启用文件夹汇总） */
  backfillDone?: number
  backfillTotal?: number
}

/** 一次文件夹扫描走的增量模式（`sync_pass.mode` 的取值）。 */
export type SyncMode = "full" | "condstore" | "qresync" | "reset" | "noop"

/** 「同步状态」面板里的最近扫描记录（来自持久化的 `sync_pass`，不是会话事件）。 */
export interface SyncPassSummary {
  id: number
  folderId: string
  kind: string
  /** 未知/损坏的库值不回退成 full（会误导），统一为 null */
  mode: SyncMode | null
  startedAt: number
  finishedAt: number | null
  /** 时长毫秒；还没结束为 null */
  durationMs: number | null
  /** 本轮新增落库封数；对账轮没有这个字段 */
  added: number | null
  /** 本轮取回的头部封数；对账轮没有这个字段 */
  fetched: number | null
  error: string | null
}

/** 「同步状态」面板里单个文件夹的一行（只读快照，打开面板不会触发 IMAP 请求）。 */
export interface FolderSyncSnapshot {
  id: string
  path: string
  name: string
  role: FolderRole
  enabled: boolean
  /** 本地已落库封数 */
  localCount: number
  unreadCount: number
  /** 最近一次 STATUS / SELECT 看到的服务端封数；拿不到为 null */
  serverCount: number | null
  lastSyncedUid: number
  uidNext: number | null
  /** null = 还没开始回溯；< 1 = 已翻到底 */
  backfillUid: number | null
  /** 正在补齐这个文件夹时的进度 */
  backfill: { done: number; total: number } | null
  /** 当前正在这个文件夹上做的事 */
  busy: "fetching" | "backfilling" | null
  /** 会话内最后一次同步完成时刻 */
  lastSyncAt: number | null
  /** 最近一次扫描走的模式；从没扫过为 null */
  syncMode: SyncMode | null
  /** 最近一次扫描结束时刻（无论成功失败） */
  lastScanAt: number | null
  /** 最近一次扫描的错误；成功后清空。删除守卫被拒时是 `guard:empty|mass|incomplete` */
  lastError: string | null
  /** 本次 SELECT 看到的 HIGHESTMODSEQ（十进制字符串；服务器不支持时为 null） */
  highestModseq: string | null
  /** UIDVALIDITY 重建次数（folder.sync_epoch）；> 0 表示这箱重建过 */
  syncEpoch: number
}

/** 「同步状态」面板里单个账户的快照。 */
export interface AccountSyncSnapshot {
  accountId: string
  email: string
  displayName: string | null
  host: string
  port: number
  security: Security
  state: SyncState
  folder?: string
  error?: string
  startedAt?: number
  lastSyncAt?: number
  progress?: { folder: string; fetched: number; total: number }
  bodies?: { done: number; total: number }
  backfilling: boolean
  reconciling: boolean
  /** 还没有跑完的队列任务数（入队 +1，结束 -1） */
  pendingTasks: number
  /** 待推送到服务器的已读/未读条数 */
  pendingFlags: number
  /** 已本地搬走、等待对账回填真实 UID 的移动条数（无 UIDPLUS 服务器） */
  pendingMoves: number
  /** 正在跑「立即归档 / 自动归档」 */
  archiving: boolean
  /** 正在清空文件夹 */
  emptying: boolean
  /** 最近几轮扫描（持久化，重启后仍在；新的在前） */
  recentPasses: SyncPassSummary[]
  /** 首次同步进度；没跑过或已清空为 null */
  firstSync: FirstSyncSnapshot | null
  nextPollAt?: number
  nextReconcileAt?: number
  nextRetryAt?: number
  totals: {
    enabledFolders: number
    localMessages: number
    unread: number
    missingBody: number
  }
  folders: FolderSyncSnapshot[]
}

/** 主进程事件循环延迟（monitorEventLoopDelay，最近一个采样窗口）。 */
export interface EventLoopStats {
  /** 当前窗口已采样的时长（ms）；0 表示还没开始采样 */
  windowMs: number
  /** 以下单位均为毫秒 */
  p50: number
  p95: number
  p99: number
  max: number
  samples: number
}

export interface SyncOverview {
  generatedAt: number
  accounts: AccountSyncSnapshot[]
  /** 主进程事件循环延迟：判断要不要做 P4 进程拆分就看 p95 */
  eventLoop: EventLoopStats
}

export type SyncEvent =
  | { type: "state"; status: SyncStatus }
  | { type: "progress"; accountId?: string; folder: string; fetched: number; total?: number }
  /** 同步时预下载正文的进度（历史邮件的正文补齐）。 */
  | { type: "bodies"; accountId?: string; done: number; total: number; finished?: boolean }
  | {
      type: "backfill"
      accountId?: string
      folderId: string
      folder: string
      done: number
      total: number
      /** 该文件夹的历史已经补完（或没得补） */
      finished?: boolean
    }
  | { type: "messages"; accountId?: string; folderId: string; added: number; bodiesDone?: boolean }
  /** 双向对账的结果：本地库被服务器状态修正了多少条（界面据此重拉列表）。 */
  | { type: "reconcile"; accountId?: string; added: number; removed: number; moved: number; flags: number; folders?: number }
  /** 删除守卫拦下了一次可疑的批量删除（服务器列表为空/缺失过半/扫描不完整）。 */
  | {
      type: "guard"
      accountId?: string
      folderId: string
      folder: string
      reason: "incomplete" | "empty" | "mass"
      known: number
      missing: number
    }
  | { type: "archive"; accountId?: string; archived: number; skipped: number; failed: number; stopped?: boolean }
  /** 历史邮件的收件人/抄送姓名按原始头修正过（界面据此重拉列表，不弹新邮件提示）。 */
  | { type: "recipients"; accountId?: string; updated: number }
  /** 服务器文件夹树刷新后有增删：空邮箱/首次连接也要立刻让侧栏重拉清单。 */
  | { type: "folders"; accountId?: string; added: number; removed: number }
  /** 首次同步阶段推进（持久化在 `first_sync`；ready 后不再发）。 */
  | {
      type: "first-sync"
      accountId: string
      phase: FirstSyncPhase
      foldersTotal: number
      foldersDone: number
      messagesFetched: number
      /** 补全历史阶段的真实回溯进度（跨全部启用文件夹汇总） */
      backfillDone?: number
      backfillTotal?: number
      /** 当前正在同步的文件夹 path */
      folder?: string
      /** 首次同步完成（phase=ready） */
      done?: boolean
      error?: string
      /** 已暂停（用户手动暂停） */
      paused?: boolean
      /** 完成时的总用时（毫秒），用于 Toast 总结 */
      durationMs?: number
    }

/** 本地归档规则（每账户一条，存 setting 表，JSON） */
export interface ArchiveRule {
  enabled: boolean
  /** 只归档这个月数之前的邮件 */
  months: number
  /** inbox = 只归档收件箱；all = 收件箱 + 自建文件夹（系统箱永远不归档） */
  scope: "inbox" | "all"
  /** 单轮最多处理多少封，避免一口气搬空 */
  batchSize: number
  lastRunAt: number | null
  lastResult: ArchiveResult | null
}

export interface ArchiveResult {
  at: number
  archived: number
  skipped: number
  failed: number
  /** 用户在安全点停止了本轮（不是失败） */
  stopped?: boolean
}

/** 「清空文件夹」进行中的进度（主进程按批推送）。 */
export interface FolderEmptyProgress {
  folderId: string
  /** server = 正在删服务器副本；local = 正在清本地行 */
  phase: "server" | "local"
  done: number
  total: number
  /** 已确认删除 / 仍失败的数量（服务器阶段按 UID，本地阶段按行） */
  deleted: number
  failed: number
}

/** 「立即归档」进行中的进度（主进程按封推送）。 */
export interface ArchiveProgress {
  accountId: string
  /** 已处理封数 / 本轮候选总数 */
  done: number
  total: number
  archived: number
  skipped: number
  failed: number
  /** 当前正在处理的邮件主题（可选，用于进度文案） */
  subject?: string
}

/** 自动存档当前状态（重开弹窗 / 后台运行时恢复进度用）。 */
export interface ArchiveState {
  running: boolean
  progress: ArchiveProgress | null
}

/** UI 可写的规则字段；lastRun* 由主进程回写 */
export type ArchiveRuleInput = Pick<ArchiveRule, "enabled" | "months" | "scope" | "batchSize">

export interface ArchivePreview {
  /** 符合规则的邮件数 */
  total: number
  /** 整封大小合计（用于预估要处理的邮件量） */
  bytes: number
  /** 其中还没缓存、需要先下载的附件 */
  pendingAttachments: number
  pendingAttachmentBytes: number
}

/** 归档规则的默认值：默认关闭，由用户显式启用后才会删服务器副本 */
export const ARCHIVE_DEFAULTS: ArchiveRule = {
  enabled: false,
  months: 6,
  scope: "all",
  batchSize: 100,
  lastRunAt: null,
  lastResult: null
}

export interface MailApi {
  accounts: {
    list(): Promise<Account[]>
    test(input: AccountInput): Promise<TestResult>
    /** 保存前发现：真实登录 + LIST/STATUS，不拉邮件、不落库 */
    discover(input: AccountInput): Promise<DiscoveryResult>
    create(input: AccountCreateInput): Promise<Account>
    update(id: string, patch: Partial<AccountInput>): Promise<Account>
    remove(id: string): Promise<void>
  }
  folders: {
    list(accountId?: string): Promise<Folder[]>
    /** 扫描服务器文件夹清单并写库，供「选择文件夹」使用 */
    scan(accountId: string): Promise<Folder[]>
    /** 保存勾选：paths 为要启用的路径，其余隐藏；收件箱强制启用 */
    setEnabled(accountId: string, paths: string[]): Promise<Folder[]>
    /** 侧栏自建文件夹拖拽排序：按给定 id 顺序重写 sort_order */
    reorder(ids: string[]): Promise<void>
    /** 清空文件夹的进度；返回取消订阅函数 */
    onEmptyProgress(cb: (progress: FolderEmptyProgress) => void): () => void
    /** 整箱标为已读（本地 + 服务器一次 STORE） */
    markRead(folderId: string): Promise<{ updated: number }>
    /** 清空文件夹：把其中的邮件全部移到「已删除」（可恢复） */
    trashAll(folderId: string): Promise<{ moved: number; failed: number }>
    /** 清空文件夹（服务器与本地永久删除；邮箱管理页用） */
    empty(folderId: string): Promise<{ deleted: number; failed: number; stopped?: boolean }>
    /** 安全点停止清空：当前一批结束后收尾 */
    stopEmpty(folderId: string): Promise<boolean>
    /** 清空 MailDesk 本地文件夹（只动本地库与附件缓存） */
    emptyLocal(folderId: string): Promise<{ deleted: number; failed: number }>
    /** 邮箱管理：按文件夹统计本地邮件数与正文体积（不含附件） */
    usage(accountId: string): Promise<FolderUsage[]>
    /** MailDesk 本地文件夹（收件箱 / 已发送 / 用户自建） */
    local(): Promise<Folder[]>
    /** 确保账户有专属本地归档文件夹（没有时按需创建，供本地已删除复原等场景使用） */
    ensureArchive(accountId: string): Promise<Folder | null>
    /** 新建一个 MailDesk 本地文件夹 */
    createLocal(name: string): Promise<Folder>
    /** 重命名本地文件夹（只改本地库） */
    renameLocal(id: string, name: string): Promise<Folder>
    /** 删除本地文件夹及其中的邮件（收件箱/已发送不可删） */
    deleteLocal(id: string): Promise<{ deleted: number }>
  }
  archive: {
    /** 读账户的归档规则（没有就返回默认值，默认关闭） */
    rule(accountId: string): Promise<ArchiveRule>
    saveRule(accountId: string, rule: ArchiveRuleInput): Promise<ArchiveRule>
    /** 只读预览：按规则数一遍候选邮件 / 待下载附件，不联网、不改库 */
    preview(accountId: string, rule: ArchiveRuleInput): Promise<ArchivePreview>
    /** 手动跑一轮：先缓存正文与附件，再删服务器副本 */
    run(accountId: string): Promise<ArchiveResult>
    /** 安全点停止：当前一封处理完后收尾 */
    stop(accountId: string): Promise<boolean>
    /** 后台是否正在归档以及当前进度（重开弹窗时恢复显示） */
    state(accountId: string): Promise<ArchiveState>
    /** 归档进度（按封推送）；返回取消订阅函数 */
    onProgress(cb: (progress: ArchiveProgress) => void): () => void
  }
  messages: {
    /** 一次返回该文件夹全部邮件：连接上账户就全量下载，不做渐进式分页。 */
    list(folderId: string): Promise<MessageSummary[]>
    get(id: string): Promise<MessageDetail>
    /** 按 id 取摘要（不含正文），附件管理页「打开所属邮件」用 */
    summary(id: string): Promise<MessageSummary | null>
    setRead(ids: string[], read: boolean): Promise<void>
    setFlagged(ids: string[], flagged: boolean): Promise<void>
    /** 移动到指定文件夹：服务端 MOVE，本地行原地改 folder/uid，正文缓存不丢。 */
    move(ids: string[], targetFolderId: string): Promise<{ moved: number; failed: number }>
    /** 复制到指定文件夹：服务端 COPY / APPEND，本地镜像一份；源邮件不动。 */
    copy(ids: string[], targetFolderId: string): Promise<{ copied: number; failed: number }>
    /** 删除：默认进垃圾箱（可恢复），permanent 为 true 时永久删除。 */
    remove(ids: string[], permanent?: boolean): Promise<{ deleted: number; failed: number }>
    /** 各文件夹未读数（以本地库为准），key 是 folderId。 */
    unreadCounts(): Promise<Record<string, number>>
  }
  attachments: {
    /** 弹保存对话框，把远程附件取下来写到用户选的路径。 */
    save(messageId: string, attachmentId: string): Promise<AttachmentSaveResult>
    /** 一次选目录，把这封邮件的所有附件落盘；失败项单独返回，不再把部分失败当全部成功。 */
    saveAll(messageId: string): Promise<{
      saved: number
      failed: number
      savedIds: string[]
      failedIds: string[]
      dir?: string
      error?: string
    }>
    /** 图片附件的 data URL，只用于内联预览（上限 8MB）。 */
    preview(messageId: string, attachmentId: string): Promise<AttachmentPreviewResult>
    /** 取到临时目录并用系统默认程序打开（图片以外的附件走这条）。 */
    open(messageId: string, attachmentId: string): Promise<{ ok: boolean; error?: string; path?: string }>
    /** 下载进度；返回取消订阅函数。 */
    onProgress(cb: (progress: AttachmentProgress) => void): () => void
    /** 当前会话的下载列表（下载中 + 最近完成）。 */
    downloads(): Promise<DownloadTask[]>
    /** 取消一个还在下载的附件。 */
    cancelDownload(attachmentId: string): Promise<boolean>
    /** 在资源管理器里定位已下载的文件。 */
    reveal(attachmentId: string): Promise<boolean>
    /** 清空已完成/已取消/失败的记录（进行中的不动），返回清掉多少条。 */
    clearDownloads(): Promise<number>
    /** 下载列表变化；返回取消订阅函数。 */
    onDownloads(cb: (tasks: DownloadTask[]) => void): () => void
    /** 附件管理页：按筛选条件分页查询（只含启用文件夹）。 */
    list(query: AttachmentListQuery): Promise<{ items: AttachmentListItem[]; total: number }>
    /** 按需下载到缓存（走下载管理器，有进度、可取消）。 */
    download(
      messageId: string,
      attachmentId: string
    ): Promise<{ ok: boolean; path?: string; error?: string }>
    /** 定位本地文件：reveal = 在资源管理器显示，copy = 复制路径。 */
    locate(
      messageId: string,
      attachmentId: string,
      action: "reveal" | "copy"
    ): Promise<{ ok: boolean; path?: string }>
    /** 删除本地副本（缓存目录），状态回到「未下载」；用户另存的文件保留。 */
    remove(messageId: string, attachmentId: string): Promise<{ ok: boolean; error?: string }>
    /** 批量下载到缓存：主进程串行执行并逐项沿用 download 状态/进度事件；期间暂停新的自动预取。 */
    batchDownload(items: AttachmentBatchItem[]): Promise<AttachmentBatchSummary>
    /** 批量保存到目录：主进程弹一次目录选择框，逐项 ensure 本地文件后复制并记录 local_path。 */
    batchSave(items: AttachmentBatchItem[]): Promise<AttachmentBatchSummary>
    /** 批量删除本地副本：只处理已下载且 removable 的项，主进程再次校验唯一副本保护。 */
    batchRemove(items: AttachmentBatchItem[]): Promise<AttachmentBatchSummary>
    /** 取消当前批量任务：停止正在处理的一项并清空剩余队列；返回是否真的取消了一个任务。 */
    cancelBatch(batchId: string): Promise<boolean>
    /** 批量任务状态（运行中计数 / 完成 / 取消）；返回取消订阅函数。 */
    onBatch(cb: (state: AttachmentBatchState) => void): () => void
    /** 附件状态（预取/下载开始与结束）；返回取消订阅函数。 */
    onState(cb: (event: AttachmentStateEvent) => void): () => void
  }
  search: {
    query(q: string, opts?: SearchOptions): Promise<MessageSummary[]>
    /** 与 query 使用同一套条件，返回命中总数（用于「找到 N 封」与截断提示） */
    count(q: string, opts?: SearchOptions): Promise<number>
  }
  sync: {
    now(accountId?: string): Promise<void>
    /** 不传 accountId 时返回全局最活跃的账户（旧行为）；按账户投影时传入当前账户。 */
    status(accountId?: string): Promise<SyncStatus>
    /** 全量只读快照：账户 + 文件夹 + 定时器，供「同步状态」面板使用 */
    overview(): Promise<SyncOverview>
    /** 重连某个账户（error / disconnected 时用） */
    reconnect(accountId: string): Promise<boolean>
    /** 暂停首次同步（当前批次结束后停止，保留游标与已下载数据） */
    pauseFirstSync(accountId: string): Promise<void>
    /** 恢复首次同步（从暂停时的阶段继续） */
    resumeFirstSync(accountId: string): Promise<void>
    /** dev-only：保留账户/凭据/文件夹勾选，清空本机邮件与缓存后重新首次同步（生产不注册 handler） */
    devResetFirstSync(accountId: string): Promise<{ removedMessages: number }>
    /** 订阅同步事件，返回取消订阅函数。 */
    onEvent(cb: (event: SyncEvent) => void): () => void
  }
  notify: {
    /** 点击系统通知后打开对应邮件；返回取消订阅函数。 */
    onOpen(cb: (messageId: string) => void): () => void
  }
  settings: {
    get(): Promise<Settings>
    set(patch: Partial<Settings>): Promise<Settings>
  }
  app: {
    getInfo(): Promise<AppInfo>
    openExternal(url: string): Promise<void>
    /** 让窗口底色跟随页面主题，避免拖动/缩放时闪出白色。 */
    setChrome(color: { background: string; symbol: string }): Promise<void>
    /** 自绘标题栏的窗口控制（窗口是 frame: false，系统按钮不存在）。 */
    minimizeWindow(): Promise<void>
    toggleMaximizeWindow(): Promise<void>
    closeWindow(): Promise<void>
    /** 订阅最大化状态变化，返回取消订阅函数。 */
    onMaximizeChange(cb: (maximized: boolean) => void): () => void
    /** 主进程日志文件路径（同步状态面板展示用） */
    logPath(): Promise<string>
    /** 在资源管理器里定位日志文件 */
    openLogFolder(): Promise<boolean>
  }
}
