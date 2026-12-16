import { logger } from "../log"
import { ImapFlow } from "imapflow"
import type { ExpungeEvent, FlagsEvent, MessageStructureObject } from "imapflow"
import { readFile } from "node:fs/promises"
import type {
  Account,
  AccountSyncSnapshot,
  ArchiveProgress,
  AttachmentPrefetchState,
  AttachmentProgress,
  AttachmentStateEvent,
  FirstSyncPhase,
  FirstSyncSnapshot,
  Folder,
  FolderEmptyProgress,
  SyncEvent,
  SyncMode,
  SyncState,
  SyncStatus
} from "@shared/types"
import { ipcError } from "@shared/errors"
import {
  getFolder,
  findFolderByPath,
  listFolders,
  listLocalFolders,
  ensureArchiveFolder,
  updateFolderCounts,
  resetBackfillUid,
  updateBackfillUid,
  updateFolderCursor
} from "../db/folders"
import {
  archiveIntoLocalFolder,
  countFolder,
  countMessagesNeedingBody,
  deleteMessageByUid,
  deleteMessages as deleteMessageRows,
  duplicateMessage,
  getMessage,
  getMessageAttachments,
  getMessageLocator,
  hasUnresolvedInlineImages,
  markFolderReadRows,
  messageIdsByUids,
  resetFolderAfterUidValidity,
  messageLocators,
  updateFlagsByUid,
  messagesMissingBodyBytes,
  messagesMissingSnippet,
  setMessageBodyBytes,
  moveMessageRow,
  moveMessageToServerRow,
  needsBody,
  nextLocalUid,
  messageIdsInFolder,
  oldestUid,
  saveIncomingWithCarry,
  settlePendingMoves,
  setSnippet
} from "../db/messages"
import type { IncomingMessage } from "../db/messages"
import { getSettings } from "../db/settings"
import { loadPrefetchQueue, savePrefetchQueue, type PrefetchQueueEntry } from "../db/attachment-prefetch"
import { clearFolderCarry } from "../db/carry"
import { countPendingMovesForAccount, upsertPendingMove } from "../db/pending"
import {
  abandonIncompletePasses,
  clearFolderSyncError,
  deletePendingFlag,
  deletePendingFlags,
  deletePendingFlagsForFolder,
  finishSyncPass,
  folderSyncStates,
  getFolderSyncFacts,
  loadFolderServerSnapshots,
  loadPendingFlags,
  recentSyncPassSummaries,
  resetFolderSyncFacts,
  saveFolderServerSnapshot,
  setFolderHighestModseq,
  setFolderLastError,
  setFolderScan,
  startSyncPass,
  upsertPendingFlag
} from "../db/sync-state"
import { getArchiveRule, recordArchiveRun } from "../db/archive"
import { addFirstSyncMessages, getFirstSync, updateFirstSync } from "../db/first-sync"
import { runArchive, type ArchiveRunOutcome } from "./archive"
import { buildEml, type EmlAttachment } from "./eml"
import {
  attachmentCachePath,
  cachedFile,
  copyAttachmentCache,
  dropMessageCaches,
  type CachedAttachment
} from "../attachments"
import { openPassword } from "../security/credentials"
import { buildImapOptions } from "./connection"
import { AttachmentDownloader } from "./attachment-download"
import { BodySync } from "./bodies"
import { reconcileFolders } from "./reconcile"
import { planPass, toStoredMode } from "./plan"
import { refreshAttachmentFlags as runRefreshAttachmentFlags, refreshRecipientNames as runRefreshRecipientNames } from "./maintenance"
import {
  refreshFolders as runRefreshFolders,
  refreshInboxStatus as runRefreshInboxStatus,
  type FolderRefreshContext,
  type FolderRefreshChange
} from "./folder-refresh"
import {
  toIncoming,
  toSnippet
} from "./parse"

/** 首次同步只拉最近的若干封（PRD FR-05.1），其余靠翻页时再补。 */
const FIRST_SYNC_LIMIT = 500
const SECONDARY_LIMIT = 200
const BATCH_SIZE = 50
/**
 * 历史回溯每批的封数（只带 BODYSTRUCTURE 的头部，约 1-3KB/封）。
 * 慢链路上一个批次就是一个往返，200 → 500 能把翻完整个邮箱的往返数砍掉六成。
 */
const BACKFILL_BATCH = 500
/** 清空文件夹时服务器/本地每批处理的 UID/行数，批间让出事件循环并上报进度。 */
const EMPTY_BATCH = 500
/**
 * 正文下载的并发连接数由设置项 `bodyConcurrency` 提供（1–6，默认 5）。
 * 附件预取复用 worker 0：不额外占会话，imapflow 会把同一条连接上的命令串起来。
 */
/** 正文 worker 的 socket 超时：比主连接的 120s 短一截，但 40s 对弱网/大附件太激进（2026-11-30 稳定优先）。 */
const BODY_SOCKET_TIMEOUT = 90_000
/** worker 空闲保活间隔：比网关的回收窗口短一截，别让它有机会静默断掉 */
const BODY_KEEPALIVE_MS = 60_000
/**
 * 增量同步最多这么多封时顺手把正文取回来（正常收信）；超过就交给后台正文链，
 * 别让首次同步 / 一次补几百封历史时卡在「已同步」之前。
 */
const INLINE_BODY_LIMIT = 150
/** 重连退避上限。 */
const BACKOFF_MAX = 60_000
/**
 * 单个文件夹中途断流时的重试次数（不含首次）。企业网关/VPN 经常在一次 FETCH 里把连接掐掉，
 * 只靠 60s 兜底轮询太慢；这里在账户级重连之外再加一层「同一文件夹就地重试」。
 * 速度让位于稳定：每次重试都会从已落库的游标继续，不会重拉已经进库的批次。
 */
const FOLDER_RETRIES = 3
/** 主连接健康检查：半开 socket 不会触发 close 事件，靠定时检查 usable 发现并重连。 */
const HEALTH_INTERVAL = 30_000
/** 值得直接重试的错误（其它错误如权限/文件夹不存在重试也没用）。 */
const TRANSIENT_ERROR = /timeout|socket|connection|closed|close|bye|eof|econn|epipe|etimedout|network|unavailable|not available/i
/**
 * 兜底轮询间隔。IDLE 在部分服务商（实测 QQ）上不会主动推送新邮件，只有客户端再说话时才回
 * EXISTS；所以除了保持 IDLE，还要定时轻量地对 INBOX 做一次增量同步（SELECT 一次，几十毫秒）。
 */
const POLL_INTERVAL = 60_000
// MAILDESK_SYNC_DEBUG=1 时打印每个文件夹的同步/对账明细，排查「邮件没进来/没删掉」
const DEBUG = Boolean(process.env.MAILDESK_SYNC_DEBUG)
/**
 * 双向对账间隔：本地 ↔ 服务端的差异（删信、移动、已读态）只能靠对比 UID 集合发现，
 * QQ 不推 VANISHED 也没有 CONDSTORE，所以定时做一次全账户比对。
 */
const RECONCILE_INTERVAL = 3 * 60_000
/** 自动存档检查间隔：6 小时扫一轮；两次运行至少隔 1 小时，避免频繁触网。 */
const ARCHIVE_INTERVAL = 6 * 60 * 60_000
const ARCHIVE_MIN_GAP = 60 * 60_000
/** 文件夹树（LIST + STATUS + 增删）多久刷一次；对账的其余轮次只问收件箱。 */
const FOLDER_REFRESH_INTERVAL = 15 * 60_000
/** 对账多久做一次全量扫描（按轮数算，5 轮 × 3 分钟 = 15 分钟）。其余轮次只看 STATUS 快照。 */
const DEEP_RECONCILE_EVERY = 5

/**
 * 列表头 + BODYSTRUCTURE：BODYSTRUCTURE 用来定位正文块与附件 part。
 * 正文随后按 part 号单独取（见 fetchBodies），不把附件二进制顺带拉下来。
 */
const STRUCTURE_QUERY = {
  envelope: true,
  flags: true,
  internalDate: true,
  size: true,
  bodyStructure: true,
  // 收件人/抄送的姓名只在原始头里可靠（QQ 的 ENVELOPE 会给本地部分）
  headers: ["to", "cc"]
}

const FETCH_QUERY = STRUCTURE_QUERY

/** 历史回溯同样要结构：正文预下载靠它找 part。 */
const HEADER_QUERY = STRUCTURE_QUERY

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))



export interface EngineHooks {
  emit(event: SyncEvent): void
  /** 附件状态（附件管理页用）：预取/下载开始与结束。 */
  emitAttachmentState(event: AttachmentStateEvent): void
  /** 附件进度：预取也推进度，带 source: "prefetch"。 */
  emitAttachmentProgress(progress: AttachmentProgress): void
  /** 立即归档进行中的进度（归档对话框用）。 */
  emitArchiveProgress(progress: ArchiveProgress): void
  /** 清空文件夹进行中的进度（邮箱管理对话框用）。 */
  emitEmptyProgress(progress: FolderEmptyProgress): void
}

/**
 * 每个账户一个实例，内部串行队列：所有 IMAP 命令都排在同一个 Promise 链上，
 * IDLE 与手动同步不会互相打断（PRD FR-05.7）。
 */
export class SyncEngine {
  private client: ImapFlow | null = null
  /** 正文下载的额外连接（下标 0 起，主连接不算）；服务端拒绝会话时留空。 */
  private bodyClients: (ImapFlow | undefined)[] = []
  /** 正文连接的 NOOP 保活定时器（按下标一一对应 bodyClients） */
  private bodyKeepAlives = new Map<number, NodeJS.Timeout>()
  private queue: Promise<unknown> = Promise.resolve()
  private stopped = false

  /** 附件下载器：连接与状态通过回调注入，下载去重/取消/预取都在它内部。 */
  private readonly attachments = new AttachmentDownloader({
    client: () => this.client,
    ensureConnected: () => this.ensureConnected(),
    workerClient: () => this.ensureWorkerClient(0),
    stopped: () => this.stopped,
    emitState: (event) => this.hooks.emitAttachmentState(event),
    emitProgress: (progress) => this.hooks.emitAttachmentProgress(progress),
    messageExists: (messageId) => {
      try {
        getMessageLocator(messageId)
        return true
      } catch {
        return false
      }
    }
  })
  private state: SyncState = "disconnected"
  private folderPath?: string
  private error?: string
  private lastSyncAt?: number
  private startedAt?: number
  private progress?: { folder: string; fetched: number; total: number }
  private failures = 0
  private retryTimer: NodeJS.Timeout | null = null
  /** 主连接健康检查定时器（半开 socket 自愈） */
  private healthTimer: NodeJS.Timeout | null = null
  /** 并发调用 ensureConnected 时共用同一次 connect，避免附件重试同时开出多条主连接 */
  private connectPromise: Promise<void> | null = null
  private pollTimer: NodeJS.Timeout | null = null
  private reconcileTimer: NodeJS.Timeout | null = null
  private archiveTimer: NodeJS.Timeout | null = null
  private reconciling = false
  /** 上一次对账的开始时刻：手动同步与 3 分钟定时器排队撞车时，跳过刚跑过的定时轮。 */
  private lastReconcileStartedAt = 0
  /** 上次成功刷新文件夹树（LIST + STATUS）的时刻；0 表示本进程还没刷过。 */
  private lastFolderRefreshAt = 0
  /** 本轮 LIST 拿到的 STATUS 快照（messages:unseen:uidNext），未变化就不必全量扫 UID。 */
  private folderStatus = new Map<string, string>()
  /** 上一次对账真正扫描过的快照，用来判断「这 3 分钟有没有变化」。 */
  private lastReconcileStatus = new Map<string, string>()
  private reconcileRounds = 0
  private backfilling = false
  /** 本地已读/未读待推送到服务器，key 为 "folderId:uid"。 */
  private readonly pendingFlags = new Map<string, boolean>()
  /**
   * 服务端 flags/expunge 事件可能成批到达（QRESYNC SELECT、手机端批量已读）。
   * 计数合并到一次刷新，避免每个事件都 COUNT 整箱。
   */
  private readonly dirtyCounts = new Set<string>()
  private countsTimer: NodeJS.Timeout | null = null
  /** 合并到下一次计数刷新一并上报的服务器侧删除 / 标志变化数。 */
  private dirtyExpunged = 0
  private dirtyFlagChanges = 0
  /**
   * 本地操作（移动/删除/整箱已读）自己会触发 EXPUNGE/FLAGS 事件；
   * 这些操作已经在本地改好行，事件再落一次会和「先 MOVE 后改 uid」抢顺序
   * （实测可能把刚移动的行删掉）。操作期间暂停事件处理，结束后靠对账兜底。
   */
  private suppressServerEvents = 0
  /** 队列里还没跑完的任务数（同步状态面板展示用）。 */
  private pendingTasks = 0
  /** 最近一次 STATUS / SELECT 看到的服务端封数（只读快照，不发起请求）。 */
  private readonly serverCounts = new Map<string, number>()
  /** 会话内每个文件夹最后一次同步完成的时刻。 */
  private readonly lastFolderSyncAt = new Map<string, number>()
  /** 会话内已经尝试过补内嵌图的邮件，避免每次点开都回服务器要一次。 */
  private readonly repairedInline = new Set<string>()
  /**
   * 新邮件自动预取附件：只有账户已经同步过（不是首次导入）才启用；
   * 首次同步/历史回溯的邮件不触发，否则等于把整个邮箱的附件全下下来。
   */
  private autoPrefetchReady = false
  /** 持久化的待预取队列（新邮件到达入队；完成移除；失败/超限跳过保留重试） */
  private prefetchQueue = new Map<string, PrefetchQueueEntry>()
  private autoPrefetchRunning = false
  /** 手动批量操作进行中：暂停启动新的预取邮件（正在跑的那封允许收尾），结束后恢复 */
  private autoPrefetchPaused = false
  private autoPrefetchTimer: NodeJS.Timeout | null = null
  /** 当前正在回溯的文件夹与进度。 */
  private backfillProgress: { folderId: string; done: number; total: number } | null = null
  /** 首次同步进度（持久化在 first_sync）；ready 或没有记录时为 null。 */
  private firstSync: FirstSyncSnapshot | null = null
  /** 正在跑首次同步：非收件箱文件夹不内联正文。 */
  private firstSyncActive = false
  /** 回溯完成后要执行的收尾（首次同步 ready）。回溯已在跑时后来者也能挂上。 */
  private backfillDoneHook: (() => void) | null = null
  /** 正在跑的后台回溯（删除账户前要等它收尾，避免删库后还在写）。 */
  private backfillPromise: Promise<void> | null = null
  /** 进行中的归档轮次：手动与定时共用，重复调用返回同一个 Promise。 */
  private archivePromise: Promise<ArchiveRunOutcome> | null = null
  /** 进行中的清空文件夹操作：同一文件夹重复调用复用；不同文件夹排队。 */
  private emptyTask: { folderId: string; promise: Promise<{ deleted: number; failed: number; stopped?: boolean }> } | null = null
  /** 用户在安全点停止归档 / 清空（不停止引擎，只结束当前轮）。 */
  private archiveHalt = false
  private emptyHalt = false
  private nextPollAt?: number
  private nextReconcileAt?: number
  private nextRetryAt?: number

  constructor(
    private readonly account: Account,
    private readonly hooks: EngineHooks
  ) {
    // 首次同步中断后从已完成的阶段续跑；ready 的记录只留作历史
    const first = getFirstSync(account.id)
    this.firstSync = first && first.phase !== "ready" ? first : null
    // 已有游标且没有未完成的首次同步才算「同步过」：首次连接期间（含后台回溯阶段）
    // 不启动新邮件附件预取，把带宽/连接留给首次拉取；期间到达的新邮件先登记，首次同步 ready 后再补预取。
    this.autoPrefetchReady =
      !this.firstSync &&
      listFolders(account.id).some(
        (folder) => folder.uidValidity !== null && folder.lastSyncedUid > 0
      )
    // 重启后续跑上次未完成的预取（含失败重试、超限跳过的条目）
    try {
      this.prefetchQueue = new Map(
        loadPrefetchQueue(account.id).map((entry) => [entry.messageId, entry])
      )
    } catch (error) {
      logger.warn("[sync] load prefetch queue failed", account.email, String(error))
    }
    // 同步事实重启后继续：待推送已读、上次成功扫描的快照都不再依赖内存。
    // 有持久化快照时首轮走浅对账，启动不再对所有文件夹枚举 1:*。
    for (const row of loadPendingFlags(account.id)) {
      this.pendingFlags.set(row.folderId + ":" + String(row.uid), row.seen)
    }
    for (const [folderId, snapshot] of loadFolderServerSnapshots(account.id)) {
      this.lastReconcileStatus.set(folderId, snapshot)
    }
    if (this.lastReconcileStatus.size > 0) this.reconcileRounds = 1
    // 字段初始化里读 this.account 会拿到 undefined（parameter property 在 constructor body 才赋值），所以放这里
    this.bodies = new BodySync({
      accountId: account.id,
      accountEmail: account.email,
      concurrency: () => getSettings().bodyConcurrency,
      onBodySaved: (messageId) => this.handleBodySaved(messageId),
      client: () => this.client,
      workerClient: (index) => this.ensureWorkerClient(index),
      stopped: () => this.stopped,
      emit: (event) => this.hooks.emit(event)
    })
  }

  /** 正文链（补齐 / 回溯 / 内嵌图）见 sync/bodies.ts；这里只保留转发与状态读取。 */
  private readonly bodies: BodySync

  private fetchBodies(
    folderId: string,
    items: { uid: number; structure?: MessageStructureObject }[],
    client: ImapFlow | null = this.client
  ): Promise<void> {
    return this.bodies.fetch(folderId, items, client)
  }

  private bodyBackfillLoop(): Promise<void> {
    return this.bodies.runBackfill()
  }

  private kickBodyBackfill(): void {
    this.bodies.kick()
  }

  status(): SyncStatus {
    return {
      state: this.state,
      accountId: this.account.id,
      folder: this.folderPath,
      lastSyncAt: this.lastSyncAt,
      error: this.error,
      startedAt: this.startedAt,
      progress: this.progress,
      bodies: this.bodies.progress,
      firstSync: this.firstSync
    }
  }

  /** 返回首轮 bootstrap 的 Promise，方便调用方（自检 / 首次同步）等到真的连上。 */
  start(): Promise<void> {
    // 上一个进程可能死在 pass 中途：先把悬挂记录标成中断，面板才不会永远显示「进行中」
    abandonIncompletePasses(this.account.id)
    return this.schedule(() => this.bootstrap())
  }

  /**
   * 「同步状态」面板用的只读快照：只读内存与本地库，**不发起任何 IMAP 请求**，
   * 所以打开面板不会打断正在跑的同步。
   */
  snapshot(): AccountSyncSnapshot {
    const folders = listFolders(this.account.id)
    const enabled = folders.filter((folder) => folder.enabled)
    const syncStates = folderSyncStates(this.account.id)
    let localMessages = 0
    let unread = 0
    for (const folder of enabled) {
      localMessages += folder.totalCount
      unread += folder.unreadCount
    }
    return {
      accountId: this.account.id,
      email: this.account.email,
      displayName: this.account.displayName,
      host: this.account.imapHost,
      port: this.account.imapPort,
      security: this.account.security,
      state: this.state,
      folder: this.folderPath,
      error: this.error,
      startedAt: this.startedAt,
      lastSyncAt: this.lastSyncAt,
      progress: this.progress,
      bodies: this.bodies.progress,
      backfilling: this.backfilling,
      reconciling: this.reconciling,
      pendingTasks: this.pendingTasks,
      pendingFlags: this.pendingFlags.size,
      pendingMoves: countPendingMovesForAccount(this.account.id),
      archiving: this.archivePromise !== null,
      emptying: this.emptyTask !== null,
      recentPasses: recentSyncPassSummaries(this.account.id),
      firstSync: this.firstSync,
      nextPollAt: this.nextPollAt,
      nextReconcileAt: this.nextReconcileAt,
      nextRetryAt: this.nextRetryAt,
      totals: {
        enabledFolders: enabled.length,
        localMessages,
        unread,
        missingBody: countMessagesNeedingBody(this.account.id)
      },
      folders: folders.map((folder) => {
        const state = syncStates.get(folder.id)
        return {
          id: folder.id,
          path: folder.path,
          name: folder.name,
          role: folder.role,
          enabled: folder.enabled,
          localCount: folder.totalCount,
          unreadCount: folder.unreadCount,
          serverCount: this.serverCounts.get(folder.id) ?? null,
          lastSyncedUid: folder.lastSyncedUid,
          uidNext: folder.uidNext,
          backfillUid: folder.backfillUid,
          backfill:
            this.backfillProgress?.folderId === folder.id
              ? { done: this.backfillProgress.done, total: this.backfillProgress.total }
              : null,
          busy:
            this.state === "fetching" && this.folderPath === folder.path
              ? "fetching"
              : this.backfillProgress?.folderId === folder.id
                ? "backfilling"
                : null,
          lastSyncAt: this.lastFolderSyncAt.get(folder.id) ?? null,
          syncMode: state?.mode ?? null,
          lastScanAt: state?.lastScanAt ?? null,
          lastError: state?.lastError ?? null,
          highestModseq: state?.highestModseq ?? null,
          syncEpoch: state?.syncEpoch ?? 0
        }
      })
    }
  }

  stop(): void {
    this.stopped = true
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.retryTimer = null
    if (this.healthTimer) clearInterval(this.healthTimer)
    this.healthTimer = null
    if (this.pollTimer) clearInterval(this.pollTimer)
    this.pollTimer = null
    if (this.reconcileTimer) clearInterval(this.reconcileTimer)
    this.reconcileTimer = null
    if (this.archiveTimer) clearInterval(this.archiveTimer)
    this.archiveTimer = null
    if (this.countsTimer) clearTimeout(this.countsTimer)
    this.countsTimer = null
    this.dirtyCounts.clear()
    this.nextPollAt = undefined
    this.nextReconcileAt = undefined
    this.nextRetryAt = undefined
    // 终止进行中的附件下载（含重试退避中的任务）并广播 canceled，下载管理器里不会留下永远「下载中」的行
    if (this.autoPrefetchTimer) {
      clearTimeout(this.autoPrefetchTimer)
      this.autoPrefetchTimer = null
    }
    this.attachments.cancelAll()
    const client = this.client
    this.client = null
    if (client) void client.logout().catch(() => undefined)
    // 正文下载的额外会话也要收掉，否则进程退出前服务端会多挂几条会话
    this.stopWorkerKeepAlive()
    for (const worker of this.bodyClients) {
      if (worker) void worker.logout().catch(() => undefined)
    }
    this.bodyClients = []
    this.setState("disconnected")
  }

  /**
   * 停止并等待进行中的队列任务/回溯收尾（删除账户前用）。
   * 不无限等：网络卡住时最多等 `timeoutMs`，之后删库，最多留下几条被外键拒绝的写日志。
   */
  async stopAndDrain(timeoutMs = 5_000): Promise<void> {
    this.stop()
    const waits: Promise<unknown>[] = [this.queue.catch(() => undefined)]
    if (this.backfillPromise) waits.push(this.backfillPromise.catch(() => undefined))
    await Promise.race([Promise.all(waits).then(() => undefined), sleep(timeoutMs)])
  }

  syncNow(): Promise<void> {
    return this.schedule(async () => {
      this.failures = 0
      this.startedAt = Date.now()
      try {
        await this.ensureConnected()
        await this.syncAll()
        // 首次同步还没 ready（后台回溯中）时手动同步也不提前放开预取，等 finishFirstSync 统一放开
        if (!this.firstSync) {
          this.autoPrefetchReady = true
          this.flushPendingAutoPrefetch()
        }
        await this.reconcileAccount("manual")
        await this.openInboxForIdle()
        this.lastSyncAt = Date.now()
        this.setState("idling")
      } catch (error) {
        // 单个文件夹/单批正文失败不能把整个引擎留在「正在同步」：记下来，连接还在就交给
        // 兜底轮询与对账自愈，连接没了才退避重连。
        if (!this.stopped) this.recover("syncNow", error)
      }
      this.startPolling()
      this.startReconcileTimer()
      this.startHealthWatch()
      this.startBackfill()
      this.startArchiveTimer()
      // 重连/启动成功后补一次检查：断网或睡眠正好错过 6h tick 时不必再等一轮
      this.maybeArchiveOnTimer()
    })
  }


  /**
   * 正文下载专用连接（不参与 IDLE、不接管任何同步状态）。服务端限制并发会话时
   * connect 会失败，这里只记一次日志并退回主连接，不影响同步本身。
   */
  private async ensureWorkerClient(index: number): Promise<ImapFlow | null> {
    if (this.stopped) return null
    const existing = this.bodyClients[index]
    if (existing?.usable) return existing
    if (existing) {
      this.bodyClients[index] = undefined
      this.stopWorkerKeepAlive(index)
      void existing.logout().catch(() => undefined)
    }
    const password = await openPassword(this.account.id)
    if (!password) return null
    const client = new ImapFlow(
      buildImapOptions(
        {
          host: this.account.imapHost,
          port: this.account.imapPort,
          security: this.account.security,
          username: this.account.username
        },
        password,
        // 正文连接不等 IDLE：空闲时靠下面的 NOOP 保活，超时改短（网关 2~3 分钟就回收）
        { disableAutoIdle: true, socketTimeout: BODY_SOCKET_TIMEOUT }
      )
    )
    client.on("error", (error) => {
      logger.error("[sync] body worker error", this.account.email, String(error))
      this.bodyClients[index] = undefined
      this.stopWorkerKeepAlive(index)
    })
    client.on("close", () => {
      this.bodyClients[index] = undefined
      this.stopWorkerKeepAlive(index)
    })
    try {
      await client.connect()
    } catch (error) {
      logger.error("[sync] body worker connect failed", this.account.email, String(error))
      return null
    }
    this.bodyClients[index] = client
    // 空闲保活：发一条 NOOP，避免服务端静默回收后「下一个请求干等 40s 才超时」
    const timer = setInterval(() => {
      if (!client.usable) return
      void client.noop().catch(() => undefined)
    }, BODY_KEEPALIVE_MS)
    timer.unref?.()
    this.bodyKeepAlives.set(index, timer)
    if (DEBUG) logger.info("[sync] body worker connected", this.account.email, index + 2)
    return client
  }

  /** 收掉某条正文连接的保活定时器；不传 index 表示全部。 */
  private stopWorkerKeepAlive(index?: number): void {
    if (index === undefined) {
      for (const timer of this.bodyKeepAlives.values()) clearInterval(timer)
      this.bodyKeepAlives.clear()
      return
    }
    const timer = this.bodyKeepAlives.get(index)
    if (timer) clearInterval(timer)
    this.bodyKeepAlives.delete(index)
  }

  /**
   * 点开邮件时补正文：走和同步同一条 BODYSTRUCTURE + part 路径，
   * 内嵌截图也一并取回（旧实现只取整封前 2MB 的 MIME 源，拿不到内嵌图）。
   * 正文已在库里但 HTML 仍残留 `cid:` 时，只补内嵌图，不重写附件表。
   */
  fetchBody(messageId: string): Promise<boolean> {
    return this.schedule(() => this.fetchBodyNow(messageId))
  }

  /** 归档等已在同步队列里的调用方用这个：再 schedule 一次会自锁。 */
  private fetchBodyNow(messageId: string): Promise<boolean> {
    return (async () => {
      const locator = getMessageLocator(messageId)
      if (locator.hasBody) {
        if (this.repairedInline.has(messageId) || !hasUnresolvedInlineImages(messageId)) return true
        const folder = getFolder(locator.folderId)
        if (!folder) return true
        await this.ensureConnected()
        const client = this.client
        if (!client) return true
        const lock = await client.getMailboxLock(folder.path)
        try {
          const found = await client.fetchOne(String(locator.uid), { bodyStructure: true }, { uid: true })
          if (!found || !found.bodyStructure) return true
          const repaired = await this.bodies.repairInlineImages(
            locator.uid,
            messageId,
            found.bodyStructure,
            client
          )
          // 只有真补上了才记住；网络失败下次打开还能再试
          if (repaired) this.repairedInline.add(messageId)
        } finally {
          lock.release()
        }
        return true
      }
      const folder = getFolder(locator.folderId)
      if (!folder) return false
      await this.ensureConnected()
      const client = this.client
      if (!client) return false
      const lock = await client.getMailboxLock(folder.path)
      try {
        const found = await client.fetchOne(String(locator.uid), { bodyStructure: true }, { uid: true })
        if (!found || !found.bodyStructure) return false
        await this.fetchBodies(folder.id, [{ uid: locator.uid, structure: found.bodyStructure }], client)
        return getMessageLocator(messageId).hasBody
      } finally {
        lock.release()
      }
    })()
  }

  /** 附件下载交给 AttachmentDownloader（见 sync/attachment-download.ts），这里只保留对外 API。 */
  downloadAttachment(
    messageId: string,
    attachmentId: string,
    onProgress?: (loaded: number, total: number | null) => void
  ): Promise<CachedAttachment | null> {
    return this.attachments.download(messageId, attachmentId, onProgress)
  }

  /** 手动「立即归档」：走同步队列，和收信/对账串行 */
  archiveNow(): Promise<ArchiveRunOutcome> {
    // 同一账户同一时刻只允许一轮归档：手动和定时重叠时复用同一个 Promise，
    // 不再往队列里塞第二轮（否则两轮候选会重叠，纯属浪费）。
    if (this.archivePromise) return this.archivePromise
    this.archiveHalt = false
    const task = this.schedule(() => this.archivePass())
    this.archivePromise = task
    void task.finally(() => {
      if (this.archivePromise === task) this.archivePromise = null
    })
    return task
  }

  /** 归档安全点停止：当前一封结束就收尾；已经归档的保留。 */
  stopArchiveNow(): boolean {
    if (!this.archivePromise) return false
    this.archiveHalt = true
    return true
  }

  /** 清空安全点停止：当前一批结束就收尾；已删的保留。 */
  stopEmptyNow(folderId?: string): boolean {
    if (!this.emptyTask || (folderId && this.emptyTask.folderId !== folderId)) return false
    this.emptyHalt = true
    return true
  }

  /** 定时器用：规则关着就什么都不做，避免每一轮都去读库之后又空跑 */
  private maybeArchiveOnTimer(): void {
    if (this.stopped || this.archivePromise) return
    if (!this.connectionUsable()) return
    const rule = getArchiveRule(this.account.id)
    if (!rule.enabled || !this.autoPrefetchReady) return
    if (rule.lastRunAt && Date.now() - rule.lastRunAt < ARCHIVE_MIN_GAP) return
    void this.archiveNow().catch((error) => {
      logger.error("[archive] timer run failed", this.account.email, String(error))
    })
  }

  private async archivePass(): Promise<ArchiveRunOutcome> {
    const rule = getArchiveRule(this.account.id)
    const passId = startSyncPass({
      accountId: this.account.id,
      folderId: "",
      kind: "archive",
      mode: "full"
    })
    let outcome: ArchiveRunOutcome | null = null
    let passError: string | undefined
    try {
      await this.ensureConnected()
      outcome = await runArchive(
        {
          accountId: this.account.id,
          accountEmail: this.account.email,
          client: () => this.client,
          ensureConnected: () => this.ensureConnected(),
          stopped: () => this.stopped,
          ensureBody: (messageId) => this.fetchBodyNow(messageId),
          cacheAttachment: async (messageId, attachmentId) => {
            const cached = await this.attachments.download(messageId, attachmentId, undefined, "prefetch")
            return cached !== null
          },
          deleteServerCopy: (folder, uid) => this.deleteServerCopy(folder, uid),
          shouldStop: () => this.archiveHalt,
          // 归档行已搬到本地账户：源 UID 的待推送已读状态不再有意义
          onArchived: (_messageId, folderId, uid) => {
            this.pendingFlags.delete(folderId + ":" + String(uid))
            deletePendingFlag(folderId, uid)
          }
        },
        rule,
        {
          limit: rule.batchSize,
          // 按账户归档：每个 IMAP 账户在 MailDesk 下有自己的固定归档文件夹（迁移 v25 / 首次运行时创建）
          targetFolderId: ensureArchiveFolder(this.account).id,
          onProgress: (progress) =>
            this.hooks.emitArchiveProgress({ accountId: this.account.id, ...progress })
        }
      )
      recordArchiveRun(this.account.id, {
        at: outcome.at,
        archived: outcome.archived,
        skipped: outcome.skipped,
        failed: outcome.failed
      })
      if (outcome.archived > 0) {
        // 列表要刷新「仅本地」徽标与未读角标
        this.hooks.emit({
          type: "archive",
          accountId: this.account.id,
          archived: outcome.archived,
          skipped: outcome.skipped,
          failed: outcome.failed,
          ...(outcome.halted ? { stopped: true } : {})
        })
        for (const folder of [...listFolders(this.account.id), ...listLocalFolders()]) {
          updateFolderCounts(folder.id, countFolder(folder.id))
        }
      }
      return outcome
    } catch (error) {
      passError = error instanceof Error ? error.message : String(error)
      throw error
    } finally {
      finishSyncPass(
        passId,
        outcome
          ? {
              archived: outcome.archived,
              skipped: outcome.skipped,
              failed: outcome.failed,
              elapsedMs: Date.now() - outcome.at
            }
          : { reason: "archive" },
        passError
      )
      // 归档逐封拿过 mailbox lock，最后选中的可能是自建文件夹：切回 INBOX，
      // 否则 IDLE 会挂错箱，新邮件要等 60s 轮询（2026-12-14 审计）。
      await this.openInboxForIdle()
    }
  }

  /** 归档时删除服务器副本：只有本地正文与附件都确认齐全后才会调到这里。 */
  private async deleteServerCopy(folder: Folder, uid: number): Promise<void> {
    const client = this.client
    if (!client) throw ipcError("network", "未连接")
    const lock = await client.getMailboxLock(folder.path)
    try {
      // 没有 UIDPLUS 时，imapflow 退化成普通 EXPUNGE：会清掉本箱所有 \Deleted。
      // 先只读检查有没有「别人挂着的待删除」；有就跳过这一封，绝不为归档误删别的邮件。
      if (!client.capabilities.has("UIDPLUS")) {
        const pending = await client.search({ deleted: true }, { uid: true })
        if (pending === false || pending === undefined) {
          throw new Error("无法确认服务器上的待删除邮件，跳过本次删除")
        }
        const others = pending.map(Number).filter((item) => item !== uid)
        if (others.length > 0) {
          throw new Error(
            `服务器上还有 ${others.length} 封其它待删除邮件，跳过本次删除以免误删（下一轮重试）`
          )
        }
      }
      // 这里是本地发起的删除：EXPUNGE 事件由本地逻辑收尾，不要在事件里再删一次
      const ok = await this.withoutServerEvents(() =>
        client.messageDelete(String(uid), { uid: true })
      )
      if (ok) return
      // imapflow 删除失败返回 false（不抛异常）。先确认是不是「服务器上已经没有了」：
      // 确实不存在才算成功，否则必须让这封跳过，绝不能把服务器上还在的邮件标成已归档。
      const stillThere = await client.fetchOne(String(uid), { flags: true }, { uid: true })
      if (!stillThere) return
      throw new Error("服务器拒绝删除（STORE \\Deleted / EXPUNGE 失败）")
    } finally {
      lock.release()
    }
  }

  /**
   * 服务器邮件 → MailDesk 本地文件夹：和自动归档同一套安全顺序
   * （正文 + 全部附件先落本地，再删服务器副本，最后改 folder_id）。
   */
  moveToLocalFolder(ids: string[], targetFolderId: string): Promise<{ moved: number; failed: number }> {
    return this.schedule(async () => {
      await this.ensureConnected()
      let moved = 0
      let failed = 0
      const sourceFolders = new Set<string>()
      for (const id of ids) {
        if (this.stopped) break
        let locator: ReturnType<typeof getMessageLocator>
        try {
          locator = getMessageLocator(id)
        } catch {
          failed += 1
          continue
        }
        const folder = getFolder(locator.folderId)
        if (!folder || folder.local) {
          failed += 1
          continue
        }
        // pending_move 的服务器副本在目标箱，这里拿不到它的真实 UID；先拒绝，
        // 等对账认领后再移动，避免把负数 UID 发给服务器
        if (locator.uid < 1) {
          failed += 1
          continue
        }
        sourceFolders.add(folder.id)
        try {
          if (!(await this.fetchBodyNow(id))) throw new Error("正文未取全")
          for (const attachment of getMessageAttachments(id)) {
            // 统一经下载器校验文件（cachedAt 可能过期），缺了就补下
            const cached = await this.attachments.download(id, attachment.id, undefined, "prefetch")
            if (!cached) throw new Error("附件未取全")
          }
          await this.deleteServerCopy(folder, locator.uid)
          archiveIntoLocalFolder(id, targetFolderId, Date.now())
          // 搬走后源 UID 的待推送已读状态不再有意义
          this.pendingFlags.delete(folder.id + ":" + String(locator.uid))
          deletePendingFlag(folder.id, locator.uid)
          moved += 1
        } catch (error) {
          failed += 1
          logger.error("[sync] move to local failed", this.account.email, folder.path, locator.uid, String(error))
        }
      }
      for (const folderId of [...sourceFolders, targetFolderId]) {
        updateFolderCounts(folderId, countFolder(folderId))
      }
      this.hooks.emit({ type: "messages", accountId: this.account.id, folderId: "", added: 0 })
      // 逐封 SELECT 过源文件夹：结束后切回 INBOX，IDLE 才能继续盯收件箱
      await this.openInboxForIdle()
      return { moved, failed }
    })
  }

  /**
   * MailDesk 本地邮件 → 服务器文件夹：本地缓存重建成 MIME 后 APPEND。
   * 附件缓存不全时整封失败，不删本地行（避免两头都没有）。
   */
  moveToServerFolder(ids: string[], targetFolderId: string): Promise<{ moved: number; failed: number }> {
    return this.schedule(async () => {
      const target = getFolder(targetFolderId)
      if (!target || target.local) throw ipcError("not-found", "folder")
      await this.ensureConnected()
      const client = this.client
      if (!client) throw ipcError("network", "未连接")
      let moved = 0
      let failed = 0
      const sourceFolders = new Set<string>()
      for (const id of ids) {
        if (this.stopped) break
        try {
          const detail = getMessage(id)
          sourceFolders.add(detail.folderId)
          const uid = await this.appendMessage(id, target, client)
          if (typeof uid === "number") {
            moveMessageToServerRow(id, target.id, uid)
          } else {
            // 没有 APPENDUID：本地行交给目标文件夹下一次对账重新拉回
            dropMessageCaches([id])
            deleteMessageRows([id])
          }
          moved += 1
        } catch (error) {
          failed += 1
          logger.error("[sync] append to server failed", this.account.email, target.path, id, String(error))
        }
      }
      for (const folderId of [...sourceFolders, target.id]) {
        updateFolderCounts(folderId, countFolder(folderId))
      }
      this.hooks.emit({ type: "messages", accountId: this.account.id, folderId: "", added: 0 })
      return { moved, failed }
    })
  }

  /** 本地缓存重建 MIME 并 APPEND 到服务器；返回 APPENDUID（服务器不支持时为 null） */
  private async appendMessage(id: string, target: Folder, client: ImapFlow): Promise<number | null> {
    const detail = getMessage(id)
    const attachments: EmlAttachment[] = []
    for (const attachment of detail.attachments) {
      const path = attachmentCachePath(id, attachment.id, attachment.filename ?? "附件")
      if (!(await cachedFile(path))) throw new Error("附件缓存已丢失")
      attachments.push({
        filename: attachment.filename,
        mime: attachment.mime,
        data: await readFile(path)
      })
    }
    const raw = buildEml({
      fromName: detail.fromName,
      fromAddr: detail.fromAddr,
      to: detail.to,
      cc: detail.cc,
      subject: detail.subject,
      sentAt: detail.sentAt,
      messageId: detail.messageId,
      bodyHtml: detail.bodyHtml,
      bodyText: detail.bodyText,
      attachments
    })
    const flags: string[] = []
    if (detail.isRead) flags.push("\\Seen")
    if (detail.isFlagged) flags.push("\\Flagged")
    const response = await client.append(
      target.path,
      raw,
      flags,
      detail.sentAt ? new Date(detail.sentAt) : undefined
    )
    if (!response) throw new Error("服务器拒绝 APPEND")
    return typeof response.uid === "number" ? response.uid : null
  }

  /** 服务器邮件 → 本地文件夹的复制：源邮件与服务器副本都不动，只复制一份到本地 */
  copyToLocalFolder(ids: string[], targetFolderId: string): Promise<{ copied: number; failed: number }> {
    return this.schedule(async () => {
      await this.ensureConnected()
      let copied = 0
      let failed = 0
      const touched = new Set<string>([targetFolderId])
      for (const id of ids) {
        if (this.stopped) break
        try {
          const locator = getMessageLocator(id)
          touched.add(locator.folderId)
          // 复制到本地后没有服务器 UID：正文与附件必须先齐全，再把缓存文件复制给新行
          if (!(await this.fetchBodyNow(id))) throw new Error("正文未取全")
          for (const attachment of getMessageAttachments(id)) {
            // 统一经下载器校验文件（cachedAt 可能过期），缺了就补下
            const cached = await this.attachments.download(id, attachment.id, undefined, "prefetch")
            if (!cached) throw new Error("附件未取全")
          }
          const duplicated = duplicateMessage(id, targetFolderId, nextLocalUid(targetFolderId), Date.now())
          try {
            for (const item of duplicated.attachments) {
              const ok = await copyAttachmentCache(id, item.fromId, item.filename, duplicated.id, item.toId)
              if (!ok) throw new Error("附件缓存复制失败")
            }
          } catch (error) {
            // 本地新邮件没有服务器副本：缓存复制失败必须回滚新行，否则留下永远下不了的「未下载」附件
            deleteMessageRows([duplicated.id])
            dropMessageCaches([duplicated.id])
            throw error
          }
          copied += 1
        } catch (error) {
          failed += 1
          logger.error("[sync] copy to local failed", this.account.email, id, String(error))
        }
      }
      for (const folderId of touched) updateFolderCounts(folderId, countFolder(folderId))
      this.hooks.emit({ type: "messages", accountId: this.account.id, folderId: "", added: 0 })
      return { copied, failed }
    })
  }

  /** 本地邮件 → 服务器文件夹的复制：APPEND 后本地也留一份镜像（附件缓存拷过去） */
  copyToServerFolder(ids: string[], targetFolderId: string): Promise<{ copied: number; failed: number }> {
    return this.schedule(async () => {
      const target = getFolder(targetFolderId)
      if (!target || target.local) throw ipcError("not-found", "folder")
      await this.ensureConnected()
      const client = this.client
      if (!client) throw ipcError("network", "未连接")
      let copied = 0
      let failed = 0
      const touched = new Set<string>([target.id])
      for (const id of ids) {
        if (this.stopped) break
        try {
          const detail = getMessage(id)
          touched.add(detail.folderId)
          const uid = await this.appendMessage(id, target, client)
          if (typeof uid === "number") {
            const duplicated = duplicateMessage(id, target.id, uid, null)
            try {
              for (const item of duplicated.attachments) {
                const ok = await copyAttachmentCache(id, item.fromId, item.filename, duplicated.id, item.toId)
                if (!ok) throw new Error("附件缓存复制失败")
              }
            } catch (error) {
              // APPEND 已成功、服务器副本存在：只清掉本地镜像行，交给下一次对账重新拉回
              deleteMessageRows([duplicated.id])
              dropMessageCaches([duplicated.id])
              logger.warn("[sync] copy to server mirror cache failed", this.account.email, id, String(error))
            }
          }
          copied += 1
        } catch (error) {
          failed += 1
          logger.error("[sync] copy to server failed", this.account.email, target.path, id, String(error))
        }
      }
      for (const folderId of touched) updateFolderCounts(folderId, countFolder(folderId))
      this.hooks.emit({ type: "messages", accountId: this.account.id, folderId: "", added: 0 })
      return { copied, failed }
    })
  }

  /** 服务器 → 服务器复制：IMAP COPY，按 COPYUID 建本地镜像；没有 COPYUID 就交给对账拉取 */
  copyServerToServer(ids: string[], targetFolderId: string): Promise<{ copied: number; failed: number }> {
    return this.schedule(async () => {
      const target = getFolder(targetFolderId)
      if (!target) throw ipcError("not-found", "folder")
      await this.ensureConnected()
      const client = this.client
      if (!client) throw ipcError("network", "未连接")
      const locators = messageLocators(ids).filter((item) => item.archivedAt === null && item.uid >= 1)
      const groups = new Map<string, typeof locators>()
      for (const item of locators) {
        const list = groups.get(item.folderId)
        if (list) list.push(item)
        else groups.set(item.folderId, [item])
      }
      let copied = 0
      let failed = ids.length - locators.length
      for (const [folderId, items] of groups) {
        const folder = getFolder(folderId)
        if (!folder || folder.local) {
          failed += items.length
          continue
        }
        const lock = await client.getMailboxLock(folder.path)
        try {
          const response = await client.messageCopy(items.map((item) => item.uid).join(","), target.path, {
            uid: true
          })
          const uidMap = response ? response.uidMap : undefined
          for (const item of items) {
            const nextUid = uidMap ? uidMap.get(item.uid) : undefined
            if (typeof nextUid === "number") {
              duplicateMessage(item.id, target.id, nextUid, null)
            }
            copied += 1
          }
        } catch (error) {
          failed += items.length
          logger.error("[sync] copy failed", this.account.email, folder.path, "->", target.path, String(error))
        } finally {
          lock.release()
        }
      }
      updateFolderCounts(target.id, countFolder(target.id))
      this.hooks.emit({ type: "messages", accountId: this.account.id, folderId: "", added: 0 })
      return { copied, failed }
    })
  }

  /**
   * 新邮件自动预取附件：只登记入持久化队列，不立刻联网。附件元数据要等正文写库后才存在，
   * 所以正文落库时会通过 `BodySyncContext.onBodySaved` 回到 `handleBodySaved` 再触发。
   * 首次同步/历史回溯的邮件不会经过这里（只在增量批次与对账新增里调用）。
   * 首次同步尚未 ready 时（含后台回溯阶段）只入队不下载，等 `finishFirstSync()` 后统一补预取，
   * 避免新邮件附件下载和首次拉取/回溯抢 300KB/s 这类受限带宽。
   * 队列按账户持久化在 setting 表：重启/崩溃/更新后可续跑；失败条目按退避重试；
   * 超限跳过的条目等设置里调整上限/开关后再试（见 `docs/attachments-audit.md` S1–S4）。
   */
  private persistPrefetchQueue(): void {
    try {
      savePrefetchQueue(this.account.id, [...this.prefetchQueue.values()])
    } catch (error) {
      logger.warn("[sync] save prefetch queue failed", this.account.email, String(error))
    }
  }

  private trackNewMessages(folderId: string, uids: number[]): void {
    if (this.stopped || uids.length === 0) return
    const now = Date.now()
    let changed = false
    // 离线很久后一次可能收到几千封：分块查 id，别撞 SQLite 的绑定参数上限
    for (let offset = 0; offset < uids.length; offset += 500) {
      const ids = [...messageIdsByUids(folderId, uids.slice(offset, offset + 500)).values()]
      for (const id of ids) {
        if (this.prefetchQueue.has(id)) continue
        this.prefetchQueue.set(id, {
          messageId: id,
          addedAt: now,
          attempts: 0,
          nextAttemptAt: 0,
          skipped: false
        })
        changed = true
      }
    }
    if (changed) this.persistPrefetchQueue()
    if (this.autoPrefetchReady) void this.drainAutoPrefetch()
  }

  /** 正文刚写库：登记过的邮件现在可以预取附件了；首次同步未完成时继续留在队列。 */
  private handleBodySaved(messageId: string): void {
    if (!this.autoPrefetchReady || this.stopped) return
    if (this.prefetchQueue.has(messageId)) void this.drainAutoPrefetch()
  }

  /** 首次同步 ready（或普通 bootstrap / 手动同步完成）后，立即重试队列里的待预取邮件。 */
  private flushPendingAutoPrefetch(): void {
    if (!this.autoPrefetchReady || this.stopped) return
    void this.drainAutoPrefetch(true)
  }

  /** 附件管理页「删除本地副本」：该附件不再被自动预取重新下载（同封其他附件照常）。 */
  suppressPrefetchAttachment(messageId: string, attachmentId: string): void {
    const entry = this.prefetchQueue.get(messageId)
    if (!entry) return
    const skip = new Set(entry.skipAttachmentIds ?? [])
    if (skip.has(attachmentId)) return
    skip.add(attachmentId)
    entry.skipAttachmentIds = [...skip]
    this.persistPrefetchQueue()
  }

  /** 附件管理页列表用：未下载行是否在待预取队列里等待重试 / 因超限跳过。 */
  prefetchStateOf(messageId: string): AttachmentPrefetchState | null {
    const entry = this.prefetchQueue.get(messageId)
    if (!entry) return null
    if (entry.skipped) return "skipped"
    if (entry.attempts > 0 && entry.nextAttemptAt > 0) return "retrying"
    return null
  }

  /** 手动批量下载 / 保存期间暂停自动预取，避免和用户主动操作抢 worker 与带宽。 */
  pauseAutoPrefetch(): void {
    this.autoPrefetchPaused = true
    if (this.autoPrefetchTimer) {
      clearTimeout(this.autoPrefetchTimer)
      this.autoPrefetchTimer = null
    }
  }

  /** 批量操作结束后恢复自动预取队列。 */
  resumeAutoPrefetch(): void {
    if (!this.autoPrefetchPaused) return
    this.autoPrefetchPaused = false
    if (this.stopped || !this.autoPrefetchReady) return
    void this.drainAutoPrefetch(true)
  }

  /** 设置里的自动下载开关 / 大小上限变化：清掉 skipped 标记并立即重试。 */
  prefetchSettingsChanged(): void {
    if (this.stopped) return
    let changed = false
    for (const entry of this.prefetchQueue.values()) {
      if (entry.skipped) {
        entry.skipped = false
        entry.nextAttemptAt = 0
        changed = true
      }
    }
    if (changed) this.persistPrefetchQueue()
    if (this.autoPrefetchReady) void this.drainAutoPrefetch(true)
  }

  private scheduleAutoPrefetchTimer(): void {
    if (this.autoPrefetchTimer) {
      clearTimeout(this.autoPrefetchTimer)
      this.autoPrefetchTimer = null
    }
    if (this.stopped || !this.autoPrefetchReady || this.autoPrefetchPaused) return
    let next = Number.POSITIVE_INFINITY
    for (const entry of this.prefetchQueue.values()) {
      if (entry.skipped) continue
      // 0 = 等正文落库后由 onBodySaved 触发，不参与定时轮询
      if (entry.nextAttemptAt <= 0) continue
      if (entry.nextAttemptAt < next) next = entry.nextAttemptAt
    }
    if (!Number.isFinite(next)) return
    const delay = Math.max(1_000, next - Date.now())
    this.autoPrefetchTimer = setTimeout(() => {
      this.autoPrefetchTimer = null
      void this.drainAutoPrefetch()
    }, delay)
    this.autoPrefetchTimer.unref?.()
  }

  /** 串行下载，避免一次收到几十封带附件的邮件时把服务端会话打满。 */
  private async drainAutoPrefetch(retryFailedNow = false): Promise<void> {
    if (this.autoPrefetchRunning || this.stopped || !this.autoPrefetchReady || this.autoPrefetchPaused) return
    if (!getSettings().attachmentPrefetch) return
    this.autoPrefetchRunning = true
    try {
      for (const [messageId, entry] of [...this.prefetchQueue]) {
        if (this.stopped || !this.autoPrefetchReady || this.autoPrefetchPaused) break
        if (entry.skipped) continue
        if (!retryFailedNow && entry.nextAttemptAt > Date.now()) continue
        // 邮件可能已被删除
        try {
          getMessageLocator(messageId)
        } catch {
          this.prefetchQueue.delete(messageId)
          this.persistPrefetchQueue()
          continue
        }
        // 正文还没落库时附件元数据不存在：等 onBodySaved 再触发
        try {
          if (needsBody(messageId)) continue
        } catch {
          this.prefetchQueue.delete(messageId)
          this.persistPrefetchQueue()
          continue
        }
        if (getMessageAttachments(messageId).length === 0) {
          this.prefetchQueue.delete(messageId)
          this.persistPrefetchQueue()
          continue
        }
        // 只用 worker 连接：调用方可能还握着主连接的文件夹锁
        const result = await this.attachments.prefetch(messageId, {
          workerOnly: true,
          skipAttachmentIds: entry.skipAttachmentIds
        })
        if (result.disabled) break
        if (!result.failed && !result.skipped) {
          this.prefetchQueue.delete(messageId)
          this.persistPrefetchQueue()
          continue
        }
        entry.attempts += 1
        if (result.skipped && !result.failed) {
          entry.skipped = true
          entry.nextAttemptAt = Number.MAX_SAFE_INTEGER
        } else {
          entry.skipped = false
          const delay = Math.min(30_000 * 2 ** Math.min(entry.attempts - 1, 6), 30 * 60_000)
          entry.nextAttemptAt = Date.now() + delay
        }
        this.persistPrefetchQueue()
        if (DEBUG) {
          logger.info("[sync] auto prefetch retry scheduled", messageId, {
            attempts: entry.attempts,
            skipped: entry.skipped
          })
        }
      }
    } finally {
      this.autoPrefetchRunning = false
    }
    this.scheduleAutoPrefetchTimer()
  }

  /** 取消正在进行的附件下载（下载管理器用）。 */
  cancelDownload(attachmentId: string): boolean {
    return this.attachments.cancel(attachmentId)
  }

  private schedule<T>(task: () => Promise<T>): Promise<T> {
    this.pendingTasks += 1
    const run = this.queue.then(task, task)
    const settled = run.finally(() => {
      this.pendingTasks = Math.max(0, this.pendingTasks - 1)
    })
    this.queue = settled.catch(() => undefined)
    return settled
  }

  private setState(state: SyncState, patch: { folder?: string; error?: string } = {}): void {
    this.state = state
    if (patch.folder !== undefined) this.folderPath = patch.folder
    if (patch.error !== undefined) this.error = patch.error
    // 「已同步 / 未连接」时没有当前文件夹，清掉上一次同步留下的箱子名，
    // 否则状态事件会带着「已同步（QQ邮件订阅）」这种误导性的后缀。
    if (state === "disconnected" || state === "idling") this.folderPath = undefined
    if (state === "idling" || state === "error" || state === "disconnected") {
      // 一轮同步结束：耗时与文件夹进度都收掉（正文补齐有自己的进度条）
      this.startedAt = undefined
      this.progress = undefined
    }
    this.hooks.emit({ type: "state", status: this.status() })
  }

  private async bootstrap(): Promise<void> {
    if (this.stopped) return
    this.startedAt = Date.now()
    try {
      // 首次同步（first_sync 未 ready）：收件箱优先、其余文件夹只取头部、最后回溯。
      // 中断/退出后从已完成的阶段续跑，不重复下载；ready 或没有记录走普通 bootstrap。
      if (this.firstSync) {
        if (this.firstSync.paused) {
          // 用户暂停：连接关掉、不自动续跑；恢复走 sync:resume-first
          this.setState("disconnected")
          return
        }
        await this.firstSyncFlow()
        return
      }
      await this.ensureConnected()
      // refreshFolders 由 reconcileAccount 开头调用（手动同步 / 3 分钟对账也会走一遍，
      // 网页版删掉的文件夹不必等重启才消失）。
      // 先对账再增量：网页版/手机端「移动」过的邮件能在对账里按 Message-ID 认领回本地行，
      // 正文缓存与已读态都不丢；顺序反过来的话 syncAll 会把它当新邮件插一行，旧行再被删掉。
      // 新文件夹（uidValidity 还是 null）对账会跳过，交给随后的 syncAll 建立游标。
      await this.reconcileAccount("bootstrap")
      await this.syncAll()
      // 首轮同步完成：之后收到的邮件才自动预取附件（首次导入的历史附件不碰）
      this.autoPrefetchReady = true
      this.flushPendingAutoPrefetch()
      await this.openInboxForIdle()
      this.lastSyncAt = Date.now()
      this.setState("idling")
      this.startPolling()
      this.startReconcileTimer()
      this.startHealthWatch()
      this.startArchiveTimer()
      // 重连/启动成功后补一次检查：断网或睡眠正好错过 6h tick 时不必再等一轮
      this.maybeArchiveOnTimer()
    } catch (error) {
      if (!this.stopped) {
        // 首次同步失败保留阶段（重启/重连后从这里续跑），只记下原因给卡片与面板
        if (this.firstSync) {
          this.patchFirstSync({ error: error instanceof Error ? error.message : String(error) })
          this.emitFirstSync()
        }
        this.recover("bootstrap", error)
      }
    } finally {
      // 首轮某一步失败也要把后台补齐挂上：连不上时它自己会立刻退出。
      // 首次同步暂停时不启动回溯，否则会绕过「暂停」继续下载历史。
      if (!this.firstSync?.paused) this.startBackfill()
    }
  }

  // ---- 首次同步（first_sync，迁移 v22） ----

  private patchFirstSync(
    patch: Partial<{
      phase: FirstSyncPhase
      foldersTotal: number
      foldersDone: number
      messagesFetched: number
      error: string | null
      completedAt: number | null
      paused: boolean
    }>
  ): void {
    if (!this.firstSync) return
    updateFirstSync(this.account.id, patch)
    this.firstSync = { ...this.firstSync, ...patch, updatedAt: Date.now() }
  }

  /** 阶段推进并发事件；卡片与同步状态页都只看这个快照。 */
  private setFirstSyncPhase(phase: FirstSyncPhase): void {
    if (!this.firstSync || this.firstSync.phase === phase) return
    this.patchFirstSync({ phase })
    this.emitFirstSync()
  }

  private emitFirstSync(extra: { folder?: string; done?: boolean; durationMs?: number } = {}): void {
    const first = this.firstSync
    if (!first) return
    this.hooks.emit({
      type: "first-sync",
      accountId: this.account.id,
      phase: first.phase,
      foldersTotal: first.foldersTotal,
      foldersDone: first.foldersDone,
      messagesFetched: first.messagesFetched,
      ...(extra.folder ? { folder: extra.folder } : {}),
      ...(extra.done ? { done: true } : {}),
      ...(extra.durationMs !== undefined ? { durationMs: extra.durationMs } : {}),
      ...(first.paused ? { paused: true } : {}),
      ...(first.error ? { error: first.error } : {})
    })
  }

  /** 已同步过的启用文件夹数（游标已建立），用来算 foldersDone；续跑时也成立。 */
  private syncedFolderCount(): number {
    return listFolders(this.account.id).filter(
      (folder) => folder.enabled && folder.uidValidity !== null
    ).length
  }

  /**
   * 发现阶段结束后把本次 STATUS 快照种进对账基线：否则 3 分钟后的第一轮对账对所有文件夹
   * 都没有「上次快照」，会立刻做一次全量 UID+FLAGS 枚举，首轮同步等于白做两遍。
   */
  private seedReconcileSnapshots(): void {
    for (const folder of listFolders(this.account.id)) {
      const snapshot = this.folderStatus.get(folder.id)
      if (!snapshot) continue
      this.lastReconcileStatus.set(folder.id, snapshot)
      saveFolderServerSnapshot(folder.id, snapshot)
    }
    this.reconcileRounds = 1
  }

  private async firstSyncFlow(): Promise<void> {
    const first = this.firstSync
    if (!first || first.paused) return
    this.firstSyncActive = true
    try {
      await this.ensureConnected()
      if (this.stopped) return
      // 重连成功：上一次失败的错误不再展示，卡片回到正常阶段
      if (this.firstSync?.error) {
        this.patchFirstSync({ error: null })
        this.emitFirstSync()
      }
      if (this.firstSync?.phase === "connecting") {
        this.setFirstSyncPhase("discovering")
      }

      if (this.firstSync?.phase === "discovering") {
        await this.refreshFolders()
        if (this.stopped) return
        this.seedReconcileSnapshots()
        const enabled = listFolders(this.account.id).filter((folder) => folder.enabled)
        this.patchFirstSync({ foldersTotal: enabled.length, foldersDone: this.syncedFolderCount() })
        this.emitFirstSync()
        this.setFirstSyncPhase("inbox")
      }

      // 收件箱优先：首屏落库后用户就能读信，其余文件夹在后台继续
      if (this.firstSync?.phase === "inbox") {
        const inbox = this.inboxFolder()
        if (inbox && inbox.enabled) {
          this.emitFirstSync({ folder: inbox.path })
          try {
            const added = await this.syncFolder(inbox, this.syncLimit(inbox))
            addFirstSyncMessages(this.account.id, added)
            if (this.firstSync) this.firstSync.messagesFetched += added
          } catch (error) {
            // 收件箱失败不阻塞其他文件夹：记下后继续，让下一轮自愈
            logger.error("[sync] first sync inbox failed", this.account.email, String(error))
          }
        }
        this.patchFirstSync({ foldersDone: this.syncedFolderCount(), error: null })
        this.emitFirstSync()
        if (this.stopped) return
        this.setFirstSyncPhase("folders")
      }

      if (this.firstSync?.phase === "folders") {
        const folders = listFolders(this.account.id).filter(
          (folder) => folder.enabled && folder.role !== "inbox"
        )
        for (const folder of folders) {
          if (this.stopped) return
          const current = getFolder(folder.id) ?? folder
          // 续跑时跳过已经建立游标的箱子，不重复扫一遍
          if (current.uidValidity !== null && current.lastSyncedUid > 0) continue
          this.emitFirstSync({ folder: folder.path })
          try {
            const added = await this.syncFolder(current, this.syncLimit(current))
            addFirstSyncMessages(this.account.id, added)
            if (this.firstSync) this.firstSync.messagesFetched += added
          } catch (error) {
            if (!this.connectionUsable()) throw error
            logger.error("[sync] first sync folder failed", this.account.email, folder.path, String(error))
          }
          this.patchFirstSync({ foldersDone: this.syncedFolderCount() })
          this.emitFirstSync({ folder: folder.path })
        }
        if (this.stopped) return
        this.setFirstSyncPhase("backfill")
      }

      // 历史回溯放在后台：头部翻到 syncDays 边界（或到底）后才把阶段推到 ready。
      // 不 await 它——大邮箱回溯要几分钟，不能让「立即同步」和已读推送排在队列后面。
      if (this.firstSync?.phase === "backfill" && !this.stopped) {
        this.emitFirstSync()
        // 注意：这里不置 autoPrefetchReady；首次同步的后台回溯还没结束，新邮件附件预取要等
        // finishFirstSync() 里 ready 后再统一补跑，避免和首次拉取抢带宽。
        await this.openInboxForIdle()
        this.lastSyncAt = Date.now()
        this.setState("idling")
        this.startPolling()
        this.startReconcileTimer()
        this.startHealthWatch()
        this.startArchiveTimer()
        // 重连/启动成功后补一次检查：断网或睡眠正好错过 6h tick 时不必再等一轮
        this.maybeArchiveOnTimer()
        this.startBackfill(() => this.finishFirstSync())
      }
    } finally {
      this.firstSyncActive = false
    }
  }

  /** 回溯完成后收尾：阶段 ready + completed_at；进程已停则保留阶段等下次续跑。 */
  private finishFirstSync(): void {
    if (this.stopped) return
    if (!this.firstSync || this.firstSync.phase !== "backfill" || this.firstSync.paused) return
    const completedAt = Date.now()
    this.patchFirstSync({ foldersDone: this.syncedFolderCount(), error: null })
    this.setFirstSyncPhase("ready")
    this.patchFirstSync({ completedAt })
    this.emitFirstSync({ done: true, durationMs: completedAt - this.firstSync.startedAt })
    // 完成后的增量走普通 bootstrap；面板需要历史时从 first_sync 表读
    this.firstSync = null
    // 首次同步全部结束才放开附件预取：把回溯期间到达的新邮件补进预取队列
    this.autoPrefetchReady = true
    this.flushPendingAutoPrefetch()
  }

  /**
   * 暂停首次同步：保留阶段与游标，停止引擎（连接、定时器、回溯），恢复时重新 start()。
   * 当前正在写的那一批会先收尾，不丢已落库数据。
   */
  async pauseFirstSync(): Promise<void> {
    if (!this.firstSync || this.firstSync.paused) return
    this.patchFirstSync({ paused: true })
    this.emitFirstSync()
    await this.stopAndDrain()
  }

  /** 历史数据修补见 sync/maintenance.ts：附件标记与收件人姓名都只跑一次。 */
  private refreshAttachmentFlags(): Promise<void> {
    return runRefreshAttachmentFlags({
      accountId: this.account.id,
      accountEmail: this.account.email,
      client: () => this.client,
      stopped: () => this.stopped,
      emitRecipients: (updated) =>
        this.hooks.emit({ type: "recipients", accountId: this.account.id, updated })
    })
  }

  private refreshRecipientNames(): Promise<void> {
    return runRefreshRecipientNames({
      accountId: this.account.id,
      accountEmail: this.account.email,
      client: () => this.client,
      stopped: () => this.stopped,
      emitRecipients: (updated) =>
        this.hooks.emit({ type: "recipients", accountId: this.account.id, updated })
    })
  }

  private startReconcileTimer(): void {
    if (this.reconcileTimer) return
    this.nextReconcileAt = Date.now() + RECONCILE_INTERVAL
    this.reconcileTimer = setInterval(() => {
      this.nextReconcileAt = Date.now() + RECONCILE_INTERVAL
      if (this.stopped) return
      if (!this.connectionUsable()) {
        this.dropDeadConnection()
        return
      }
      // 对账会逐个文件夹取 UID+FLAGS，排在同步队列里，别和正文拉取抢锁
      void this.schedule(() => this.reconcileAccount("timer")).catch(() => undefined)
    }, RECONCILE_INTERVAL)
  }

  private startArchiveTimer(): void {
    if (this.archiveTimer) return
    this.archiveTimer = setInterval(() => this.maybeArchiveOnTimer(), ARCHIVE_INTERVAL)
  }

  private startPolling(): void {
    if (this.pollTimer) return
    this.nextPollAt = Date.now() + POLL_INTERVAL
    this.pollTimer = setInterval(() => {
      this.nextPollAt = Date.now() + POLL_INTERVAL
      if (this.stopped) return
      if (!this.connectionUsable()) {
        this.dropDeadConnection()
        return
      }
      // 轮询走同步队列，永远排在手动同步与正文拉取之后；失败只记日志，不打断连接
      void this.schedule(() => this.pollFolders()).catch(() => undefined)
    }, POLL_INTERVAL)
  }

  /** 主连接是否可用（usable=false 往往意味着 socket 已经半死，等 close 事件可能永远等不到）。 */
  private connectionUsable(): boolean {
    return Boolean(this.client && this.client.usable)
  }

  /** 当前连接实际可用的增量能力；QRESYNC 隐含 CONDSTORE。 */
  private serverCaps(client: ImapFlow): { qresync: boolean; condstore: boolean } {
    const qresync = client.enabled.has("QRESYNC") || client.capabilities.has("QRESYNC")
    return {
      qresync,
      condstore:
        qresync ||
        client.enabled.has("CONDSTORE") ||
        client.capabilities.has("CONDSTORE")
    }
  }

  /** 本地批量操作期间暂停服务器事件处理，避免和本地行变更抢顺序。 */
  private async withoutServerEvents<T>(fn: () => Promise<T>): Promise<T> {
    this.suppressServerEvents += 1
    try {
      return await fn()
    } finally {
      this.suppressServerEvents -= 1
    }
  }

  /**
   * 只有 CONDSTORE、没有 QRESYNC 时的补丁：拉取 modseq 之后变化的标志。
   * 删除无法由 CHANGEDSINCE 得到，仍交给对账的 UID 差集；这里只对齐已读/星标。
   */
  private async fetchChangedFlags(folder: Folder, changedSince: string): Promise<number> {
    const client = this.client
    if (!client) return 0
    let changed = 0
    for await (const message of client.fetch(
      "1:*",
      { uid: true, flags: true },
      { changedSince: BigInt(changedSince) }
    )) {
      if (this.stopped) break
      const uid = Number(message.uid)
      if (!Number.isFinite(uid)) continue
      const updated = updateFlagsByUid(
        folder.id,
        uid,
        message.flags?.has("\\Seen") ?? false,
        message.flags?.has("\\Flagged") ?? false
      )
      if (updated) changed += 1
    }
    if (changed > 0) {
      this.dirtyFlagChanges += changed
      this.markCountsDirty(folder.id)
    }
    return changed
  }

  /** 丢掉已不可用的主连接并安排重连；连接还活着时什么都不做。 */
  private dropDeadConnection(): void {
    const client = this.client
    if (!client || client.usable) return
    this.client = null
    logger.warn("[sync] connection lost, reconnecting", this.account.email)
    void client.logout().catch(() => undefined)
    this.scheduleReconnect()
  }

  /** 30s 看一次主连接：企业网关静默掐断时不会给 close 事件，必须主动发现。 */
  private startHealthWatch(): void {
    if (this.healthTimer) return
    this.healthTimer = setInterval(() => {
      if (this.stopped) return
      this.dropDeadConnection()
    }, HEALTH_INTERVAL)
    this.healthTimer.unref?.()
  }

  /**
   * 60s 兜底轮询：对所有「已启用且同步过」的文件夹各做一次常规增量（quiet，不切状态灯）。
   * 只从各自游标往后取新 UID，不枚举 1:*；删除/移动/已读这些旧邮件的变化仍交给对账。
   */
  private async pollFolders(): Promise<void> {
    if (!this.connectionUsable() || this.stopped) return
    // 新文件夹（uidValidity 还是 null）没有游标，交给 syncAll 先建游标
    const folders = listFolders(this.account.id).filter(
      (folder) => folder.enabled && folder.uidValidity !== null
    )
    for (const folder of folders) {
      if (this.stopped) return
      try {
        await this.syncFolder(folder, this.syncLimit(folder), true)
      } catch (error) {
        // 连接断了：先自愈，别拿死连接把剩下的文件夹都试一遍
        if (!this.connectionUsable()) {
          this.dropDeadConnection()
          return
        }
        // 单个箱子失败（权限、刚被删）不影响其他文件夹继续轮询
        logger.error("[sync] poll folder failed", this.account.email, folder.path, String(error))
      }
    }
    if (!this.connectionUsable()) return
    await this.openInboxForIdle()
    this.lastSyncAt = Date.now()
    this.setState("idling")
  }

  private async ensureConnected(): Promise<void> {
    if (this.client?.usable) return
    // 附件下载、重连定时器、同步队列可能同时发现断线：只允许一条 connect 在飞
    if (this.connectPromise) return this.connectPromise
    const promise = this.connect().finally(() => {
      if (this.connectPromise === promise) this.connectPromise = null
    })
    this.connectPromise = promise
    return promise
  }

  private async connect(): Promise<void> {
    if (this.client?.usable) return
    if (this.client) {
      // 半开 socket：直接丢掉，不要拿它继续执行命令
      const dead = this.client
      this.client = null
      void dead.logout().catch(() => undefined)
    }
    if (this.stopped) return
    this.setState("connecting")
    const password = await openPassword(this.account.id)
    if (!password) {
      this.fail("auth", "账户缺少授权码，请重新在账户设置里填写")
      throw ipcError("auth", "missing password")
    }
    const client = new ImapFlow(
      buildImapOptions(
        {
          host: this.account.imapHost,
          port: this.account.imapPort,
          security: this.account.security,
          username: this.account.username
        },
        password,
        // imapflow 默认空闲 15s 才进 IDLE，缩短到 5s 让推送型服务商更及时
        { autoIdleDelay: 5_000 }
      )
    )

    client.on("error", (error) => {
      if (this.stopped) return
      logger.error("[sync] imap error", this.account.email, String(error))
      if (this.client === client) this.client = null
      this.fail("network", String(error))
      this.scheduleReconnect()
    })
    client.on("close", () => {
      if (this.client === client) this.client = null
      if (this.stopped) return
      this.setState("disconnected")
      this.scheduleReconnect()
    })
    client.on("exists", (data) => {
      const inbox = this.inboxFolder()
      if (!inbox || data.path !== inbox.path) return
      void this.schedule(async () => {
        await this.syncFolder(inbox, FIRST_SYNC_LIMIT)
        await this.openInboxForIdle()
        this.lastSyncAt = Date.now()
        this.setState("idling")
      }).catch(() => undefined)
    })
    // QRESYNC 开启后，服务端把 VANISHED / 变化标志以事件送达；IDLE 期间的删除与已读
    // 也能立刻落到本地，不必等 3 分钟对账。没有 QRESYNC 时 expunge 只有 seq，留给对账。
    // 旧连接被替换后仍可能吐事件，必须确认事件来自当前 client。
    client.on("expunge", (event) => {
      if (this.client === client) this.onServerExpunge(event)
    })
    client.on("flags", (event) => {
      if (this.client === client) this.onServerFlags(event)
    })

    await client.connect()
    this.client = client
    this.failures = 0
    this.error = undefined
  }

  /**
   * 服务端删除（QRESYNC VANISHED / IDLE EXPUNGE）。事件带 UID 才处理；
   * 没有 UID 的旧式 EXPUNGE 只有序列号，交给对账按 UID 差集处理。
   */
  private onServerExpunge(event: ExpungeEvent): void {
    if (this.stopped || this.suppressServerEvents > 0 || typeof event.uid !== "number") return
    const folder = findFolderByPath(this.account.id, event.path)
    if (!folder) return
    const messageId = deleteMessageByUid(folder.id, event.uid)
    if (!messageId) return
    // 附件缓存按 message id 建目录；服务器删了就没有再取回的可能
    dropMessageCaches([messageId])
    this.dirtyExpunged += 1
    this.markCountsDirty(folder.id)
    if (DEBUG) logger.info("[sync] vanished", this.account.email, folder.path, event.uid)
  }

  /**
   * 服务端标志变化。本地有同一封的待推送项且值不同时，以本地为准，等 flushFlags
   * 推上去；一旦服务器值与本地一致，就清掉待推送项，避免下次再推一遍。
   */
  private onServerFlags(event: FlagsEvent): void {
    if (this.stopped || this.suppressServerEvents > 0 || typeof event.uid !== "number") return
    const folder = findFolderByPath(this.account.id, event.path)
    if (!folder) return
    const key = folder.id + ":" + String(event.uid)
    const seen = event.flags.has("\\Seen")
    const flagged = event.flags.has("\\Flagged")
    const pending = this.pendingFlags.get(key)
    if (pending !== undefined) {
      if (pending !== seen) return
      this.pendingFlags.delete(key)
      deletePendingFlag(folder.id, event.uid)
    }
    if (!updateFlagsByUid(folder.id, event.uid, seen, flagged)) return
    this.dirtyFlagChanges += 1
    this.markCountsDirty(folder.id)
  }

  /** 批量事件合并成一次计数刷新与一次列表刷新，避免每个 UID 都 COUNT 整箱。 */
  private markCountsDirty(folderId: string): void {
    this.dirtyCounts.add(folderId)
    if (this.countsTimer) return
    this.countsTimer = setTimeout(() => {
      this.countsTimer = null
      const ids = [...this.dirtyCounts]
      this.dirtyCounts.clear()
      const removed = this.dirtyExpunged
      const flags = this.dirtyFlagChanges
      this.dirtyExpunged = 0
      this.dirtyFlagChanges = 0
      if (this.stopped || ids.length === 0) return
      for (const id of ids) updateFolderCounts(id, countFolder(id))
      // 服务器侧的删除/已读没有走本地乐观更新，必须让界面重拉当前列表；
      // 用 reconcile 事件（而非 messages + added:0）表达「本地库被服务器修正了」。
      if (removed > 0 || flags > 0) {
        this.hooks.emit({
          type: "reconcile",
          accountId: this.account.id,
          added: 0,
          removed,
          moved: 0,
          flags
        })
      }
    }, 200)
    this.countsTimer.unref?.()
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.retryTimer) return
    this.failures += 1
    const delay = Math.min(1000 * 2 ** Math.min(this.failures, 6), BACKOFF_MAX)
    if (this.failures >= 3) this.setState("error", { error: "连接中断，正在重试" })
    this.nextRetryAt = Date.now() + delay
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      this.nextRetryAt = undefined
      void this.schedule(() => this.bootstrap()).catch(() => undefined)
    }, delay)
  }

  private fail(_code: string, message: string): void {
    logger.error("[sync]", this.account.email, message)
    this.setState("error", { error: message })
  }

  /**
   * 一轮同步中途失败时的收尾：把状态从「正在同步」里拉出来，别让一个坏文件夹/坏 part
   * 把整个账户永久停在 fetching。连接还在就保留连接，交给兜底轮询与对账自愈；连接没了才退避重连。
   */
  private recover(reason: string, error: unknown): void {
    const message = error instanceof Error ? error.message : String(error)
    logger.error("[sync]", reason, "failed", this.account.email, message)
    this.setState("error", { error: message })
    if (this.connectionUsable()) {
      this.startPolling()
      this.startReconcileTimer()
      this.startHealthWatch()
      this.startArchiveTimer()
      // 重连/启动成功后补一次检查：断网或睡眠正好错过 6h tick 时不必再等一轮
      this.maybeArchiveOnTimer()
    } else {
      this.dropDeadConnection()
      if (!this.retryTimer) this.scheduleReconnect()
    }
  }

  private inboxFolder(): Folder | undefined {
    return listFolders(this.account.id).find((folder) => folder.role === "inbox")
  }

  /** 「选择文件夹」：真实连服务器刷新清单后返回全部文件夹（含 hidden）。 */
  scanFolders(): Promise<Folder[]> {
    return this.schedule(async () => {
      await this.ensureConnected()
      await this.refreshFolders()
      return listFolders(this.account.id)
    })
  }

  /** 文件夹刷新见 sync/folder-refresh.ts；这里只把引擎状态接进去。 */
  private folderContext(): FolderRefreshContext {
    return {
      accountId: this.account.id,
      accountEmail: this.account.email,
      client: () => this.client,
      inbox: () => this.inboxFolder(),
      resetStatus: () => {
        this.folderStatus = new Map()
      },
      setStatus: (folderId, status) => this.folderStatus.set(folderId, status),
      setServerCount: (folderId, count) => this.serverCounts.set(folderId, count),
      markRefreshed: () => {
        this.lastFolderRefreshAt = Date.now()
      },
      onFoldersChanged: ({ added, removed }) => {
        this.hooks.emit({ type: "folders", accountId: this.account.id, added, removed })
      }
    }
  }

  private refreshFolders(): Promise<FolderRefreshChange> {
    return runRefreshFolders(this.folderContext())
  }

  private refreshInboxStatus(): Promise<void> {
    return runRefreshInboxStatus(this.folderContext())
  }

  private async syncAll(): Promise<void> {
    const folders = listFolders(this.account.id).filter((folder) => folder.enabled)
    for (const folder of folders) {
      if (this.stopped) return
      try {
        await this.syncFolder(folder, this.syncLimit(folder))
      } catch (error) {
        // 连接已经不可用：停止本轮，让 bootstrap/syncNow 的重连逻辑接手；
        // 继续拿死连接跑剩下的文件夹只会全部失败、还把状态停在「正在同步」。
        if (!this.connectionUsable()) throw error
        // 单个箱子被服务器拒绝（权限、刚被删）不能让后面的收件箱/其他箱子都停下
        logger.error("[sync] folder sync failed", this.account.email, folder.path, String(error))
      }
    }
  }

  /** 首次同步窗口：收件箱跟随设置的每屏封数，其他文件夹用小窗口。增量轮次不用这个值。 */
  private syncLimit(folder: Folder): number {
    return folder.role === "inbox"
      ? Math.min(Math.max(getSettings().pageSize, 20), 1000)
      : SECONDARY_LIMIT
  }

  /**
   * 历史回溯的时间边界（毫秒时间戳）；null = 全部。来自账户向导第三步的 `syncDays`，
   * 只作用于回溯，收件箱首屏与增量同步不受影响。
   */
  private syncCutoff(): number | null {
    const days = this.account.syncDays
    if (!days || days <= 0) return null
    return Date.now() - days * 24 * 60 * 60 * 1000
  }

  /**
   * 后台把历史邮件补齐（PRD FR-05.2）。只取头部，一批 500 封一个 IMAP 往返；
   * 不占同步队列——每批单独拿 mailbox lock，用户点同步时能插进来。
   *
   * 两笔历史修正（附件标记、收件人姓名）也放在这里：它们只服务旧数据，修不修都不影响
   * 新邮件，没理由挡在「已同步」和 IDLE 前面。
   */
  private startBackfill(onDone?: () => void): void {
    if (onDone) this.backfillDoneHook = onDone
    if (this.backfilling || this.stopped) return
    // 连上账户就把邮箱里的邮件下载到本地；账户设了回溯边界时只翻到该边界（不做渐进式）
    logger.info("[sync] backfill start", this.account.email)
    this.backfilling = true
    // 顺序：修历史数据 → 先把已有的缺正文补齐（最近优先）→ 再往前翻历史头部。
    // 历史批次的正文由 backfillBatch 里的 kickBodyBackfill() 接力，正文链始终走后台，不挡「已同步」。
    const task = this.backgroundUpkeep()
      .then(() => this.backfillLoop())
      .catch((error) => logger.error("[sync] backfill failed", String(error)))
      .finally(() => {
        this.backfilling = false
        // 首次同步的阶段推进放在这里：回溯真的跑完才算 ready
        const hook = this.backfillDoneHook
        this.backfillDoneHook = null
        try {
          hook?.()
        } catch (error) {
          logger.error("[sync] first sync finish failed", String(error))
        }
      })
    this.backfillPromise = task
    void task.finally(() => {
      if (this.backfillPromise === task) this.backfillPromise = null
    })
  }

  /** 后台维护链：本地摘要 → 一次性历史修正 → 缺正文补齐。都是串行的，做得慢也不影响收新信。 */
  private async backgroundUpkeep(): Promise<void> {
    this.repairSnippets()
    await this.repairBodyBytes()
    await this.refreshAttachmentFlags()
    await this.refreshRecipientNames()
    await this.bodyBackfillLoop()
  }

  /**
   * 历史邮件还没写 `body_bytes`（迁移 v24 之前落库的）：分批回填，供邮箱管理统计占用。
   * 每批 50 封、批间让出事件循环，避免一次性读几百 MB 正文。
   */
  private async repairBodyBytes(): Promise<void> {
    for (let round = 0; round < 400; round += 1) {
      const rows = messagesMissingBodyBytes(this.account.id, 50)
      if (rows.length === 0) return
      for (const row of rows) setMessageBodyBytes(row.id, row.bytes)
      if (rows.length < 50) return
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
  }

  /** 正文已在库里但摘要为空的记录，本地补一次（老数据无需联网）。 */
  private repairSnippets(): void {
    // 每批只取 50 封：一次捞 500 封会把整段 HTML 正文同时读进内存，老数据首启时
    // 峰值能到几百 MB；批小一点、多跑几轮，结果完全一样（2026-12-07）
    const batch = 50
    for (let round = 0; round < 200; round += 1) {
      const rows = messagesMissingSnippet(batch)
      if (rows.length === 0) return
      for (const row of rows) {
        const snippet = toSnippet(row.bodyText || row.bodyHtml || "")
        setSnippet(row.id, snippet || " ")
      }
      if (rows.length < batch) return
    }
  }

  private async backfillLoop(): Promise<void> {
    let idleRounds = 0
    while (!this.stopped) {
      const folder = this.nextBackfillFolder()
      if (!folder) {
        logger.info("[sync] backfill done", this.account.email)
        return
      }
      let progressed = false
      try {
        progressed = await this.backfillBatch(folder)
      } catch (error) {
        // 连接抖动时让出，靠普通同步的重连逻辑恢复，不要把整个循环打死
        logger.error("[sync] backfill batch failed", folder.path, String(error))
        await sleep(5000)
      }
      if (!progressed) {
        // 这一轮没东西可补，等下一轮（新邮件进来后 totalCount 变大时会再有活）
        idleRounds += 1
        if (idleRounds >= 2) return
        await sleep(2000)
        continue
      }
      idleRounds = 0
      await sleep(120)
    }
  }

  /** 挑下一个还能往前翻的文件夹：收件箱优先，其次按侧栏顺序。 */
  private nextBackfillFolder(): Folder | undefined {
    const folders = listFolders(this.account.id).filter((folder) => folder.enabled)
    for (const folder of folders) {
      // 游标为 0 表示已经翻到最底；null 表示还没开始，用当前最小 UID 当起点
      if (folder.backfillUid !== null && folder.backfillUid < 1) continue
      if (folder.backfillUid === null && oldestUid(folder.id) === null) continue
      return folder
    }
    return undefined
  }

  /** 往前拉一批头部，返回是否真的有进展（false = 这个文件夹到底了）。 */
  private async backfillBatch(folder: Folder): Promise<boolean> {
    const client = this.client
    if (!client) return false
    // 游标而不是 MIN(uid)：服务端 UID 有空洞，空批次会让 MIN 原地不动
    const oldest = oldestUid(folder.id)
    const cursor = folder.backfillUid ?? (oldest === null ? null : oldest - 1)
    if (cursor === null || cursor < 1) {
      // 已经到最底（或本来就是空的），标成 0 免得每轮重复选中它
      updateBackfillUid(folder.id, 0)
      // 回溯到底：UIDVALIDITY 重建时没被认领的 carry 不可能再被扫到
      clearFolderCarry(folder.id)
      return true
    }
    const local = countFolder(folder.id).total
    const size = BACKFILL_BATCH
    const to = cursor
    const from = Math.max(1, to - size + 1)

    const lock = await client.getMailboxLock(folder.path)
    try {
      const mailbox = client.mailbox
      if (!mailbox) return false
      // folder.total_count 存的是本地行数（updateFolderCounts 会覆盖），不能当服务端总数用；
      // 服务端的真实封数要 SELECT 之后从 EXISTS 拿。
      const serverTotal = Number(mailbox.exists ?? 0)
      this.serverCounts.set(folder.id, serverTotal)
      // 本地已经一封不差，直接把这箱标成翻完，不必再走一遍 UID 空间
      if (serverTotal > 0 && local >= serverTotal) {
        updateBackfillUid(folder.id, 0)
        // 本地已经一封不差：carry 里剩下的都是服务器上已不存在的旧邮件
        clearFolderCarry(folder.id)
        this.backfillProgress = null
        this.lastFolderSyncAt.set(folder.id, Date.now())
        this.hooks.emit({
          type: "backfill",
          accountId: this.account.id,
          folderId: folder.id,
          folder: folder.path,
          done: local,
          total: serverTotal,
          finished: true
        })
        return true
      }
      // 正在补这箱：即使中途快照也能显示进度
      this.backfillProgress = {
        folderId: folder.id,
        done: local,
        total: Math.max(serverTotal, local)
      }
      if (folder.uidValidity !== null && Number(mailbox.uidValidity) !== folder.uidValidity) {
        // UID 体系变了，交给常规同步去清空重拉，回溯先让路
        return false
      }
      let batch: IncomingMessage[] = []
      const flush = () => {
        if (batch.length === 0) return
        saveIncomingWithCarry(folder.id, batch)
        batch = []
      }
      // 账户级回溯边界（向导第三步）：只决定「还要不要往前翻」，不影响已下载的邮件
      const cutoff = this.syncCutoff()
      let hitCutoff = false
      for await (const message of client.fetch(from + ":" + to, HEADER_QUERY, { uid: true })) {
        if (this.stopped) break
        const incoming = toIncoming(message)
        if (cutoff !== null && incoming.sentAt !== null && incoming.sentAt < cutoff) {
          // UID 大致按到达时间递增：一批里出现超出范围的就意味着更早的 UID 也不用了
          hitCutoff = true
          continue
        }
        batch.push(incoming)
        if (batch.length >= BATCH_SIZE) flush()
      }
      flush()
      // 历史批次的正文交给后台正文链（多连接并行 + 最近优先），这里只把头部铺满：
      // 一个批次几百封正文串行下载，会把「翻完历史」拖成几十分钟。
      this.kickBodyBackfill()
      // 不管这批有没有命中（UID 空洞），游标都要往前推，否则会卡在同一段死循环；
      // 到了账户的同步范围边界就直接标成翻完，不再扫更早的 UID
      updateBackfillUid(folder.id, hitCutoff ? 0 : from - 1)
      const done = countFolder(folder.id)
      updateFolderCounts(folder.id, done)
      const finished = hitCutoff || from <= 1 || (serverTotal > 0 && done.total >= serverTotal)
      if (finished) clearFolderCarry(folder.id)
      this.backfillProgress = finished
        ? null
        : { folderId: folder.id, done: done.total, total: Math.max(serverTotal, done.total) }
      this.lastFolderSyncAt.set(folder.id, Date.now())
      this.hooks.emit({
        type: "backfill",
        accountId: this.account.id,
        folderId: folder.id,
        folder: folder.path,
        done: done.total,
        total: Math.max(serverTotal, done.total),
        finished
      })
      return true
    } finally {
      lock.release()
    }
  }

  /**
   * 文件夹同步的稳定层：企业网关经常在一次 FETCH 中途断流，这里在「同一文件夹」上就地重试，
   * 每次重试都重新读游标（`syncFolderOnce` 每批已落库并推进游标），不会重拉已经进库的批次。
   * 连接不可用时不在这里硬撑——抛给 bootstrap/syncNow 的账户级重连。
   */
  private async syncFolder(folder: Folder, limit: number, quiet = false): Promise<number> {
    let current = folder
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await this.syncFolderOnce(current, limit, quiet)
      } catch (error) {
        if (this.stopped || !this.connectionUsable()) throw error
        const message = error instanceof Error ? error.message : String(error)
        if (attempt >= FOLDER_RETRIES || !TRANSIENT_ERROR.test(message)) throw error
        logger.warn(
          "[sync] folder retry",
          this.account.email,
          current.path,
          attempt + 1,
          message
        )
        await sleep(Math.min(1_000 * 2 ** attempt, 8_000))
        // 重试前重新读库：断掉的那一轮可能已经把前几批写进去、游标往前推了
        current = getFolder(folder.id) ?? current
      }
    }
  }

  private async syncFolderOnce(folder: Folder, limit: number, quiet = false): Promise<number> {
    const client = this.client
    if (!client) return 0
    // quiet 用于兜底轮询：不把状态灯切到「正在同步」，否则每分钟闪一次
    if (!quiet) this.setState("selecting", { folder: folder.path })
    // DEBUG 下把「选中 / 取头部 / 落库」的耗时分别打出来，慢链路先看是哪一段
    const startedAt = Date.now()
    // QRESYNC 只在 SELECT 时生效：有基线才带 changedSince，没有就让服务端做普通 SELECT。
    const persisted = getFolderSyncFacts(folder.id)
    const caps = this.serverCaps(client)
    const qresyncBaseline =
      persisted?.highestModseq &&
      persisted.uidValidity !== null &&
      persisted.lastSyncedUid > 0 &&
      caps.qresync
        ? { changedSince: BigInt(persisted.highestModseq), uidValidity: BigInt(persisted.uidValidity) }
        : undefined
    const lock = await client.getMailboxLock(folder.path, qresyncBaseline)
    const selectedAt = Date.now()
    let passId: number | null = null
    let passMode: SyncMode = "full"
    let uidValidityReset = false
    let added = 0
    let fetched = 0
    let passClosed = false
    const closePass = (error?: string): void => {
      if (passClosed) return
      passClosed = true
      if (passId !== null) finishSyncPass(passId, { mode: passMode, added, fetched }, error)
      // SELECT 就失败时 passId 还没建，也要把错误写进 folder.last_error
      if (passId !== null || error) {
        setFolderScan(folder.id, passMode, Date.now())
        // 成功只清普通错误；guard:* 要留到下一次健康对账，否则面板一分钟后就看不到了
        if (error) setFolderLastError(folder.id, error)
        else clearFolderSyncError(folder.id)
      }
    }
    try {
      const mailbox = client.mailbox
      if (!mailbox) return 0
      // imapflow 的 uidValidity / uidNext 可能是 bigint，node:sqlite 不接受 bigint 绑定
      const uidValidity = Number(mailbox.uidValidity)
      const uidNext = Number(mailbox.uidNext)
      // \Noselect 容器（或异常 SELECT）没有 UID 体系：不要再往下算，否则会把 NaN 写进游标
      if (!Number.isFinite(uidValidity) || !Number.isFinite(uidNext)) {
        if (DEBUG) logger.info("[sync] skip folder without uid space", folder.path)
        return 0
      }
      this.serverCounts.set(folder.id, Number(mailbox.exists ?? 0))
      const exists = Number(mailbox.exists ?? 0)
      let facts = persisted
      let lastSyncedUid = facts?.lastSyncedUid ?? folder.lastSyncedUid
      if (facts?.uidValidity != null && facts.uidValidity !== uidValidity) {
        // PRD FR-05.4：UIDVALIDITY 变了，UID 全部失效；走 carry 重建——
        // 不删附件缓存文件，正文/已读/星标/附件元数据按 Message-ID 认领回来
        logger.info("[sync] UIDVALIDITY changed", folder.path, facts.uidValidity, "->", uidValidity, "carry 重建")
        resetFolderAfterUidValidity(folder.id)
        resetBackfillUid(folder.id)
        resetFolderSyncFacts(folder.id)
        this.lastReconcileStatus.delete(folder.id)
        uidValidityReset = true
        facts = null
        lastSyncedUid = 0
      }

      // 纯决策：UIDVALIDITY / 首屏 / QRESYNC / CONDSTORE / 全量回退，见 sync/plan.ts
      const plan = planPass({
        facts: {
          uidValidity: facts?.uidValidity ?? null,
          lastSyncedUid,
          highestModseq: facts?.highestModseq ?? null,
          syncEpoch: facts?.syncEpoch ?? 0
        },
        server: {
          uidValidity,
          uidNext,
          highestModseq: mailbox.highestModseq != null ? String(mailbox.highestModseq) : null,
          exists,
          noModseq: Boolean(mailbox.noModseq)
        },
        caps,
        limit
      })
      passMode = toStoredMode(plan, uidValidityReset)
      passId = startSyncPass({
        accountId: this.account.id,
        folderId: folder.id,
        kind: plan.mode === "bootstrap" ? "bootstrap" : "delta",
        mode: passMode
      })
      // noop / reset 没有可取的区间：用 from=1、highest=0 保证不会触发 "0:*"
      const from = "from" in plan ? plan.from : 1
      const highest = "to" in plan ? plan.to : 0
      const expected = "expected" in plan ? plan.expected : 0
      if (DEBUG) {
        logger.info("[sync] plan", this.account.email, folder.path, plan.mode, {
          from,
          highest,
          expected,
          baseline: facts?.highestModseq ?? null,
          serverModseq: mailbox.highestModseq != null ? String(mailbox.highestModseq) : null
        })
      }
      // 只有增量收到的新邮件才自动预取附件
      const incremental = lastSyncedUid > 0 && plan.mode !== "bootstrap"
      let maxUid = lastSyncedUid
      const bodyItems: { uid: number; structure?: MessageStructureObject }[] = []

      // 空箱子（服务端 0 封）不要走 fetch，也不要发「0 / 1」这种进度：
      // UID 空间可能有空洞（uidNext 不等于封数），只看 highest 会误判。
      if (highest >= from && exists > 0) {
        if (!quiet) this.setState("fetching", { folder: folder.path })
        this.progress = { folder: folder.path, fetched: 0, total: expected }
        this.hooks.emit({ type: "progress", accountId: this.account.id, folder: folder.path, fetched: 0, total: expected })
        let batch: IncomingMessage[] = []
        const flush = () => {
          if (batch.length === 0) return
          added += saveIncomingWithCarry(folder.id, batch)
          // 每批落库后立刻推进游标：连接在 FETCH 中途断掉时，下次从这一批之后继续，
          // 不再从文件夹开头重拉（弱网/大邮箱下这是「稳住」的关键）。
          updateFolderCursor(folder.id, {
            uidValidity,
            uidNext,
            lastSyncedUid: Math.max(maxUid, lastSyncedUid)
          })
          this.progress = { folder: folder.path, fetched, total: expected }
          this.hooks.emit({ type: "progress", accountId: this.account.id, folder: folder.path, fetched, total: expected })
          batch = []
        }
        for await (const message of client.fetch(from + ":*", FETCH_QUERY, { uid: true })) {
          if (this.stopped) break
          const incoming = toIncoming(message)
          maxUid = Math.max(maxUid, incoming.uid)
          batch.push(incoming)
          bodyItems.push({ uid: Number(message.uid), structure: message.bodyStructure })
          fetched += 1
          if (batch.length >= BATCH_SIZE) flush()
        }
        flush()
        // UID 有空洞时「UID 跨度」永远大于实际封数，停在 183/200 会让人以为没下完；
        // fetch 结束就把进度补满，下一步直接进正文/下一个箱子。
        // 一封都没取到（全是空洞）就不再发 0 / 0 这种没有信息量的进度。
        if (fetched > 0) {
          this.progress = { folder: folder.path, fetched, total: fetched }
          this.hooks.emit({ type: "progress", accountId: this.account.id, folder: folder.path, fetched, total: fetched })
        }
      }

      // CONDSTORE 回退：QRESYNC 的 changed/vanished 已由 SELECT 期间的事件送达；
      // 只有 CONDSTORE 时显式拉一次 CHANGEDSINCE，补齐旧邮件上的已读/星标变化。
      if (plan.mode === "delta-condstore") {
        await this.fetchChangedFlags(folder, plan.changedSince)
      }

      // 光标先推进再取正文：头部落库后即使正文失败，下一轮 bodyBackfillLoop 也会按
      // idsNeedingBody 补回来，不至于让整个文件夹卡在「没同步完」。
      updateFolderCursor(folder.id, {
        uidValidity,
        uidNext,
        lastSyncedUid: maxUid
      })
      // 事实只在本次 SELECT/FETCH 成功后推进；中途失败时下轮仍用旧 modseq 重试。
      setFolderHighestModseq(
        folder.id,
        mailbox.highestModseq != null ? String(mailbox.highestModseq) : null
      )
      updateFolderCounts(folder.id, countFolder(folder.id))
      if (DEBUG) {
        logger.info("[sync] folder", folder.path, {
          from,
          highest,
          fetched,
          added,
          maxUid,
          uidValidity,
          selectMs: selectedAt - startedAt,
          fetchMs: Date.now() - selectedAt
        })
      }
      // 头部落库后先让列表出现：主题 / 发件人 / 时间立刻可见，摘要等正文下完再补。
      // 一个文件夹只多发一次整箱读取，比白等十几秒划算。
      if (added > 0) this.hooks.emit({ type: "messages", accountId: this.account.id, folderId: folder.id, added })
      if (added > 0 && incremental) {
        this.trackNewMessages(folder.id, bodyItems.map((item) => item.uid))
      }
      if (bodyItems.length > 0) {
        // 首次同步只给收件箱内联正文：其他文件夹的几百封正文交给后台链，
        // 否则「收件箱已可读」会被后续文件夹的正文拖住（2026-12-14）
        const inline = bodyItems.length <= INLINE_BODY_LIMIT && (!this.firstSyncActive || folder.role === "inbox")
        if (inline) {
          // 正常收信（几封到几十封）顺手在同一把 lock 里把正文取回来，点开时不再请求服务器
          await this.fetchBodies(folder.id, bodyItems)
          // 摘要已经写进库，补一个刷新信号（added 为 0，不触发通知气泡）
          this.hooks.emit({
            type: "messages",
            accountId: this.account.id,
            folderId: folder.id,
            added: 0,
            bodiesDone: true
          })
        } else {
          // 首次同步 / 一次几百封：几百个正文在慢链路上能卡几十秒，别挡在「已同步」和下一个文件夹前面。
          // 交给后台正文链（多连接并行），列表先可用；刚拿到的 BODYSTRUCTURE 一并塞过去，
          // 免得正文链按块再 fetch 一次结构（2026-11-29）。
          this.bodies.seed(folder.id, bodyItems)
          this.kickBodyBackfill()
        }
      }
      this.lastFolderSyncAt.set(folder.id, Date.now())
      return added
    } catch (error) {
      closePass(error instanceof Error ? error.message : String(error))
      throw error
    } finally {
      closePass()
      lock.release()
    }
  }

  /** 本地标记已读/未读后推送到服务器；断线时留在队列，等下一次对账前补发。 */
  markRead(ids: string[], read: boolean): Promise<void> {
    return this.schedule(async () => {
      const locators = messageLocators(ids)
      for (const locator of locators) {
        // 归档邮件服务器上没有 UID；负数 UID 是无 UIDPLUS 移动的 pending 行，
        // 目标文件夹认领后会回填真实 UID，这一轮先只改本地
        if (locator.archivedAt !== null || locator.uid < 1) continue
        const key = locator.folderId + ":" + String(locator.uid)
        this.pendingFlags.set(key, read)
        // 先落库再联网：进程在 flush 之前退出，重启后仍会把这次已读推上去
        upsertPendingFlag(this.account.id, locator.folderId, locator.uid, read)
      }
      // 全是本地归档邮件时不联网；本地已读态由 IPC 层直接写库
      if (!locators.some((locator) => locator.archivedAt === null && locator.uid >= 1)) return
      await this.ensureConnected()
      await this.flushFlags()
    })
  }

  /** 本地发起的移动：MOVE 一次到位；服务器回了 COPYUID 就原地改行，正文缓存与已读态都不丢。 */
  moveMessages(ids: string[], targetFolderId: string): Promise<{ moved: number; failed: number }> {
    return this.schedule(async () => {
      const target = getFolder(targetFolderId)
      if (!target) throw ipcError("not-found", "folder")
      const locators = messageLocators(ids)
      // 只有服务器上还有副本的邮件才需要联网；归档邮件只在本地换文件夹
      if (locators.some((item) => item.archivedAt === null)) await this.ensureConnected()
      const result = await this.moveByFolder(locators, target)
      this.afterLocalChange(locators.map((item) => item.folderId).concat(target.id))
      return result
    })
  }

  /** 整个文件夹标为已读：服务端一次 STORE 1:*，本地一次 SQL，不同步逐封推送。 */
  markFolderRead(folderId: string): Promise<{ updated: number }> {
    return this.schedule(async () => {
      const folder = getFolder(folderId)
      if (!folder) throw ipcError("not-found", "folder")
      await this.ensureConnected()
      const client = this.client
      if (!client) throw ipcError("network", "未连接")
      const updated = countFolder(folder.id).unread
      const lock = await client.getMailboxLock(folder.path)
      try {
        const mailbox = client.mailbox
        if (mailbox && Number(mailbox.exists ?? 0) > 0) {
          // 整箱 STORE 会为每封触发 flags 事件；本地下面一次性标完，事件无需再逐封处理
          await this.withoutServerEvents(() => client.messageFlagsAdd("1:*", ["\\Seen"], { uid: false }))
        }
      } finally {
        lock.release()
      }
      markFolderReadRows(folder.id)
      updateFolderCounts(folder.id, countFolder(folder.id))
      this.afterLocalChange([folder.id])
      return { updated }
    })
  }

  /** 清空文件夹：按批推进并上报进度；同一文件夹重复点击复用同一个 Promise。 */
  emptyFolder(folderId: string): Promise<{ deleted: number; failed: number; stopped?: boolean }> {
    if (this.emptyTask?.folderId === folderId) return this.emptyTask.promise
    const promise = this.schedule(() => this.emptyPass(folderId))
    const task = { folderId, promise }
    this.emptyTask = task
    void promise.finally(() => {
      if (this.emptyTask === task) this.emptyTask = null
    })
    return promise
  }

  private async emptyPass(folderId: string): Promise<{ deleted: number; failed: number; stopped?: boolean }> {
    this.emptyHalt = false
    const passId = startSyncPass({
      accountId: this.account.id,
      folderId: "",
      kind: "empty",
      mode: "full"
    })
    let passResult: { deleted: number; failed: number; stopped?: boolean } | null = null
    let passError: string | undefined
    try {
      const result = await (async () => {
      const folder = getFolder(folderId)
      if (!folder) throw ipcError("not-found", "folder")
      await this.ensureConnected()
      const client = this.client
      if (!client) throw ipcError("network", "未连接")
      const ids = messageIdsInFolder(folder.id)
      const locators = messageLocators(ids)
      const lock = await client.getMailboxLock(folder.path)
      let remaining: number[] | null = null
      let serverBefore = 0
      try {
        const mailbox = client.mailbox
        if (!mailbox) return { deleted: 0, failed: ids.length }
        const uids = await this.fetchAllServerUids(client)
        serverBefore = uids.length
        const left = new Set<number>()
        let processed = 0
        this.hooks.emitEmptyProgress({
          folderId: folder.id,
          phase: "server",
          done: 0,
          total: serverBefore,
          deleted: 0,
          failed: 0
        })
        let offset = 0
        for (; offset < uids.length; offset += EMPTY_BATCH) {
          if (this.stopped) break
          if (this.emptyHalt) break
          const chunk = uids.slice(offset, offset + EMPTY_BATCH)
          await this.withoutServerEvents(async () => {
            // imapflow 的 messageDelete 失败返回 false 不抛异常
            const ok = await client.messageDelete(chunk.join(","), { uid: true })
            if (!ok) logger.warn("[sync] empty batch delete returned false", folder.path)
            let pending = await this.fetchSomeServerUids(client, chunk)
            for (const uid of pending) {
              const one = await client.messageDelete(String(uid), { uid: true })
              if (!one) {
                const still = await client.fetchOne(String(uid), { flags: true }, { uid: true })
                if (still) logger.error("[sync] empty retry left", folder.path, uid)
              }
            }
            // 以复查结果为准，仍存在的留给最后统计
            pending = await this.fetchSomeServerUids(client, chunk)
            for (const uid of pending) left.add(uid)
          })
          processed += chunk.length
          this.hooks.emitEmptyProgress({
            folderId: folder.id,
            phase: "server",
            done: processed,
            total: serverBefore,
            deleted: serverBefore - left.size,
            failed: left.size
          })
        }
        if (this.emptyHalt) {
          // 还没处理的 UID 仍然留在服务器上，算进剩余，本地行保留
          for (let index = offset; index < uids.length; index += 1) left.add(uids[index])
        }
        remaining = [...left]
        if (remaining.length === 0) {
          const uidNext = Math.max(Number(mailbox.uidNext), folder.uidNext ?? 0)
          updateFolderCursor(folder.id, {
            uidValidity: Number(mailbox.uidValidity),
            uidNext,
            lastSyncedUid: Math.max(0, uidNext - 1)
          })
        }
      } catch (error) {
        setFolderLastError(folder.id, `清空失败：${error instanceof Error ? error.message : String(error)}`)
        logger.error("[sync] empty folder failed", folder.path, String(error))
        // 失败时尽量再核一次服务器；核不出来就不动本地，避免误删
        try {
          remaining = await this.fetchAllServerUids(client)
        } catch {
          return { deleted: 0, failed: ids.length }
        }
      } finally {
        lock.release()
      }

      if (remaining === null) return { deleted: 0, failed: ids.length }
      const remainingSet = new Set(remaining)
      const targetIds =
        remaining.length > 0
          ? locators.filter((item) => item.uid < 1 || !remainingSet.has(item.uid)).map((item) => item.id)
          : ids
      dropMessageCaches(targetIds)
      // 本地删行分批，批间让出事件循环（每行都触发 FTS 删除触发器）
      let done = 0
      this.hooks.emitEmptyProgress({
        folderId: folder.id,
        phase: "local",
        done: 0,
        total: targetIds.length,
        deleted: done,
        failed: remaining.length
      })
      for (let offset = 0; offset < targetIds.length; offset += 800) {
        if (this.emptyHalt) break
        const slice = targetIds.slice(offset, offset + 800)
        deleteMessageRows(slice)
        done += slice.length
        this.hooks.emitEmptyProgress({
          folderId: folder.id,
          phase: "local",
          done,
          total: targetIds.length,
          deleted: done,
          failed: remaining.length
        })
        await new Promise<void>((resolve) => setImmediate(resolve))
      }

      if (remaining.length > 0) {
        this.forgetPendingFlags(
          folder.id,
          locators
            .filter((item) => item.uid >= 1 && !remainingSet.has(item.uid))
            .map((item) => item.uid)
        )
        if (!this.emptyHalt) {
          setFolderLastError(folder.id, `清空未完成：服务器上仍有 ${remaining.length} 封`)
          logger.error("[sync] empty folder left", remaining.length, "on server", folder.path)
        }
      } else {
        clearFolderSyncError(folder.id)
        clearFolderCarry(folder.id)
        this.forgetPendingFlags(folder.id)
        resetBackfillUid(folder.id)
        this.lastFolderSyncAt.set(folder.id, Date.now())
      }
      const result = {
        deleted: remaining.length > 0 ? targetIds.length : Math.max(ids.length, serverBefore),
        failed: remaining.length
      }
      updateFolderCounts(folder.id, countFolder(folder.id))
      this.hooks.emit({ type: "messages", accountId: this.account.id, folderId: folder.id, added: 0 })
      return result

      })()
      passResult = result
      return this.emptyHalt ? { ...result, stopped: true } : result
    } catch (error) {
      passError = error instanceof Error ? error.message : String(error)
      throw error
    } finally {
      finishSyncPass(passId, passResult ?? { reason: "empty" }, passError)
    }
  }

  /** 逐封 UID 拉取（清空文件夹的复查用）。 */
  private async fetchAllServerUids(client: ImapFlow): Promise<number[]> {
    const uids: number[] = []
    for await (const message of client.fetch("1:*", { uid: true }, { uid: true })) {
      if (typeof message.uid === "number") uids.push(message.uid)
    }
    return uids
  }

  /** 只拉一组 UID 的复查（清空文件夹按批验证）。 */
  private async fetchSomeServerUids(client: ImapFlow, uids: number[]): Promise<number[]> {
    if (uids.length === 0) return []
    const left: number[] = []
    for await (const message of client.fetch(uids.join(","), { uid: true }, { uid: true })) {
      if (typeof message.uid === "number") left.push(message.uid)
    }
    return left
  }

  /** 内存与持久化队列里同时丢弃指定文件夹（或部分 UID）的待推送已读。 */
  private forgetPendingFlags(folderId: string, uids?: number[]): void {
    if (uids && uids.length > 0) {
      const wanted = new Set(uids)
      for (const key of [...this.pendingFlags.keys()]) {
        const separator = key.lastIndexOf(":")
        if (key.slice(0, separator) !== folderId) continue
        if (wanted.has(Number(key.slice(separator + 1)))) this.pendingFlags.delete(key)
      }
      deletePendingFlags(folderId, uids)
      return
    }
    const prefix = folderId + ":"
    for (const key of [...this.pendingFlags.keys()]) {
      if (key.startsWith(prefix)) this.pendingFlags.delete(key)
    }
    deletePendingFlagsForFolder(folderId)
  }

  /** 本地发起的删除：默认进垃圾箱（可恢复），永久删除才 EXPUNGE。 */
  deleteMessages(ids: string[], permanent: boolean): Promise<{ deleted: number; failed: number }> {
    return this.schedule(async () => {
      const locators = messageLocators(ids)
      // 本地归档的邮件服务器上已经没有副本：直接删本地行，不走垃圾箱/EXPUNGE
      const archived = locators.filter((item) => item.archivedAt !== null)
      const live = locators.filter((item) => item.archivedAt === null)
      if (live.length > 0) await this.ensureConnected()
      if (archived.length > 0) {
        const archivedIds = archived.map((item) => item.id)
        dropMessageCaches(archivedIds)
        deleteMessageRows(archivedIds)
      }
      const trash = listFolders(this.account.id).find((folder) => folder.role === "trash")
      let result: { deleted: number; failed: number } = { deleted: 0, failed: 0 }
      if (live.length > 0) {
        if (!permanent && trash) {
          // 已在垃圾箱里的邮件直接永久删除，否则「删除」按不出效果
          const already = live.filter((item) => item.folderId === trash.id)
          const rest = live.filter((item) => item.folderId !== trash.id)
          const moved = await this.moveByFolder(rest, trash)
          const purged = await this.purgeByFolder(already)
          result = { deleted: moved.moved + purged.deleted, failed: moved.failed + purged.failed }
        } else {
          result = await this.purgeByFolder(live)
        }
      }
      result.deleted += archived.length
      this.afterLocalChange(locators.map((item) => item.folderId).concat(trash ? [trash.id] : []))
      return result
    })
  }

  private async moveByFolder(
    locators: { id: string; folderId: string; uid: number; messageId: string | null; archivedAt: number | null }[],
    target: Folder
  ): Promise<{ moved: number; failed: number }> {
    const client = this.client
    // 已归档的邮件服务器上没有副本：只在本地换文件夹，合成负数 UID
    const archived = locators.filter((item) => item.archivedAt !== null)
    // 负数 UID = 无 UIDPLUS 的移动还在等对账认领；先不允许二次移动
    const pending = locators.filter((item) => item.archivedAt === null && item.uid < 1)
    const live = locators.filter((item) => item.archivedAt === null && item.uid >= 1)
    if (live.length > 0 && !client) throw ipcError("network", "未连接")
    let moved = 0
    let failed = 0
    for (const item of pending) {
      if (item.folderId === target.id) continue
      failed += 1
      logger.warn("[sync] move while pending", item.id, "等待上一笔移动被对账认领")
    }
    for (const item of archived) {
      if (item.folderId === target.id) continue
      try {
        moveMessageRow(item.id, target.id, nextLocalUid(target.id))
        moved += 1
      } catch (error) {
        failed += 1
        logger.error("[sync] move archived failed", item.id, String(error))
      }
    }
    const groups = new Map<string, { folder: Folder; items: typeof live }>()
    for (const item of live) {
      if (item.folderId === target.id) continue
      const folder = getFolder(item.folderId)
      if (!folder) continue
      let group = groups.get(folder.id)
      if (!group) {
        group = { folder, items: [] }
        groups.set(folder.id, group)
      }
      group.items.push(item)
    }
    for (const group of groups.values()) {
      if (!client) break
      const lock = await client.getMailboxLock(group.folder.path)
      try {
        const uids = group.items.map((item) => item.uid).join(",")
        // MOVE 会在源文件夹触发 EXPUNGE；本地行还要按 COPYUID 改成目标 UID，
        // 让事件先删掉源行会让 moveMessageRow 找不到行。操作期间暂停事件处理。
        const response = await this.withoutServerEvents(() =>
          client.messageMove(uids, target.path, { uid: true })
        )
        const uidMap = response ? response.uidMap : undefined
        for (const item of group.items) {
          const nextUid = uidMap ? uidMap.get(item.uid) : undefined
          if (typeof nextUid === "number") {
            moveMessageRow(item.id, target.id, nextUid)
          } else if (item.messageId) {
            // 无 COPYUID（QQ 等）：本地先搬到目标（合成负数 UID）并记 pending_move，
            // 目标文件夹对账看到同一 Message-ID 时回填真实 UID；正文/附件/已读都保留。
            moveMessageRow(item.id, target.id, nextLocalUid(target.id))
            upsertPendingMove({
              messageId: item.id,
              fromFolderId: group.folder.id,
              toFolderId: target.id,
              rfcMessageId: item.messageId,
              oldUid: item.uid
            })
          } else {
            // 连 Message-ID 都没有，无法回头认领：退回旧的「删本地、目标重拉」
            dropMessageCaches([item.id])
            deleteMessageRows([item.id])
          }
          moved += 1
        }
      } catch (error) {
        failed += group.items.length
        logger.error("[sync] move failed", group.folder.path, "->", target.path, String(error))
      } finally {
        lock.release()
      }
    }
    return { moved, failed }
  }

  private async purgeByFolder(
    locators: { id: string; folderId: string; uid: number }[]
  ): Promise<{ deleted: number; failed: number }> {
    const client = this.client
    // 负数 UID = pending_move 的本地行：服务器副本在目标箱，这里只清本地与 pending 记录
    const localOnly = locators.filter((item) => item.uid < 1)
    if (localOnly.length > 0) {
      const ids = localOnly.map((item) => item.id)
      dropMessageCaches(ids)
      deleteMessageRows(ids)
    }
    const remote = locators.filter((item) => item.uid >= 1)
    if (remote.length > 0 && !client) throw ipcError("network", "未连接")
    let deleted = localOnly.length
    let failed = 0
    if (!client) return { deleted, failed }
    const groups = new Map<string, { folder: Folder; items: typeof locators }>()
    for (const item of remote) {
      const folder = getFolder(item.folderId)
      if (!folder) continue
      let group = groups.get(folder.id)
      if (!group) {
        group = { folder, items: [] }
        groups.set(folder.id, group)
      }
      group.items.push(item)
    }
    for (const group of groups.values()) {
      const lock = await client.getMailboxLock(group.folder.path)
      try {
        const uidList = group.items.map((item) => item.uid)
        const uids = uidList.join(",")
        // QQ 对多 UID 的 EXPUNGE 不可靠：实测一次删 3 封只掉 1 封，剩下 2 封还在服务器上，
        // 本地行却已经删掉，下一轮对账又拉回来 —— 用户看到的就是「全选后只删了一条」。
        // 所以先整批删，再复查一遍 UID，剩下的逐封补删，最后按真实结果删本地行。
        const remaining = new Set<number>()
        await this.withoutServerEvents(async () => {
          await client.messageDelete(uids, { uid: true })
          for await (const message of client.fetch(uids, { uid: true }, { uid: true })) {
            if (typeof message.uid === "number") remaining.add(message.uid)
          }
          for (const uid of [...remaining]) {
            try {
              // 失败返回 false 不抛异常：返回 false 时再确认一次服务器上是否还在
              const ok = await client.messageDelete(String(uid), { uid: true })
              if (!ok) {
                const still = await client.fetchOne(String(uid), { flags: true }, { uid: true })
                if (still) continue
              }
              remaining.delete(uid)
            } catch (error) {
              logger.error("[sync] delete retry failed", group.folder.path, uid, String(error))
            }
          }
        })
        const gone = group.items.filter((item) => !remaining.has(item.uid))
        if (gone.length > 0) {
          const goneIds = gone.map((item) => item.id)
          dropMessageCaches(goneIds)
          deleteMessageRows(goneIds)
          this.forgetPendingFlags(
            group.folder.id,
            gone.map((item) => item.uid).filter((uid) => uid >= 1)
          )
        }
        deleted += gone.length
        failed += group.items.length - gone.length
        if (remaining.size > 0) {
          logger.error("[sync] delete left", remaining.size, "on server", group.folder.path)
        }
      } catch (error) {
        failed += group.items.length
        logger.error("[sync] delete failed", group.folder.path, String(error))
      } finally {
        lock.release()
      }
    }
    return { deleted, failed }
  }

  /** 本地改完之后刷新计数并通知界面重拉列表（added 为 0，不触发通知气泡）。 */
  private afterLocalChange(folderIds: string[]): void {
    for (const folderId of new Set(folderIds)) {
      const folder = getFolder(folderId)
      if (!folder) continue
      updateFolderCounts(folder.id, countFolder(folder.id))
    }
    this.hooks.emit({ type: "messages", accountId: this.account.id, folderId: "", added: 0 })
  }

  /** 把待推送的已读态发给服务器。必须在拿锁之前调用，内部自己加锁。 */
  private async flushFlags(): Promise<void> {
    if (this.pendingFlags.size === 0) return
    const client = this.client
    if (!client) return
    const groups = new Map<string, { folder: Folder; read: number[]; unread: number[] }>()
    for (const [key, read] of this.pendingFlags) {
      const separator = key.lastIndexOf(":")
      const folderId = key.slice(0, separator)
      const uid = Number(key.slice(separator + 1))
      const folder = getFolder(folderId)
      if (!folder || !Number.isFinite(uid)) {
        this.pendingFlags.delete(key)
        // 文件夹已删 / 脏 key：持久化队列里的残行一并清掉，避免每次启动都重试
        if (Number.isFinite(uid)) deletePendingFlag(folderId, uid)
        continue
      }
      let group = groups.get(folderId)
      if (!group) {
        group = { folder, read: [], unread: [] }
        groups.set(folderId, group)
      }
      if (read) group.read.push(uid)
      else group.unread.push(uid)
    }
    for (const [folderId, group] of groups) {
      if (this.stopped || !this.client) return
      try {
        const lock = await client.getMailboxLock(group.folder.path)
        try {
          if (group.read.length > 0) {
            await this.withoutServerEvents(() =>
              client.messageFlagsAdd(group.read.join(","), ["\\Seen"], { uid: true })
            )
            for (const uid of group.read) this.pendingFlags.delete(folderId + ":" + String(uid))
            deletePendingFlags(folderId, group.read)
          }
          if (group.unread.length > 0) {
            await this.withoutServerEvents(() =>
              client.messageFlagsRemove(group.unread.join(","), ["\\Seen"], { uid: true })
            )
            for (const uid of group.unread) this.pendingFlags.delete(folderId + ":" + String(uid))
            deletePendingFlags(folderId, group.unread)
          }
        } finally {
          lock.release()
        }
      } catch (error) {
        logger.error("[sync] push flags failed", group.folder.path, String(error))
      }
    }
  }

  /**
   * 双向对账：何时跑、跑哪些文件夹在这里决定，扫描/认领/删除/回写见 sync/reconcile.ts。
   */
  private async reconcileAccount(reason: string): Promise<void> {
    const client = this.client
    if (!client || this.stopped || this.reconciling) return
    // 手动同步后紧跟一个定时轮没有意义：队列串行执行时它会晚 1s 再扫一遍同样的文件夹
    if (reason === "timer" && Date.now() - this.lastReconcileStartedAt < 60_000) return
    this.lastReconcileStartedAt = Date.now()
    this.reconciling = true
    const passId = startSyncPass({
      accountId: this.account.id,
      folderId: "",
      kind: "reconcile",
      mode: "full"
    })
    let passError: string | undefined
    try {
      // 先推本地待发的已读态，再拿 STATUS：否则刚推上去的已读会把快照立刻弄脏
      await this.flushFlags()
      // 文件夹树（LIST + STATUS + 增删）每 15 分钟、手动同步或进程首轮才刷新；
      // 其余轮次只问收件箱 STATUS，避免每 3 分钟给每个箱子都发一遍 STATUS。
      const treeDue =
        reason === "manual" ||
        this.lastFolderRefreshAt === 0 ||
        Date.now() - this.lastFolderRefreshAt >= FOLDER_REFRESH_INTERVAL
      const folderChange = treeDue ? await this.refreshFolders() : null
      const foldersRemoved = folderChange?.removed ?? 0
      if (!treeDue) await this.refreshInboxStatus()
      const deep = this.reconcileRounds % DEEP_RECONCILE_EVERY === 0
      this.reconcileRounds += 1
      // 只对已经同步过的文件夹对账；全新文件夹交给 syncFolder 建立游标
      const folders = listFolders(this.account.id).filter(
        (folder) => folder.enabled && folder.uidValidity !== null
      )
      // pending_move 的合并只看本地库：浅对账可能整轮跳过（STATUS 没变），
      // 不能把修复逻辑留到 reconcileFolders 里，否则重复行会一直挂着。
      for (const folder of folders) {
        const settled = settlePendingMoves(folder.id)
        if (settled > 0) logger.info("[sync] pending move settled", this.account.email, folder.path, settled)
      }
      const targets = folders.filter((folder) => {
        if (deep) return true
        const current = this.folderStatus.get(folder.id)
        const previous = this.lastReconcileStatus.get(folder.id)
        // 拿不到 STATUS 快照时保守地照常扫描
        return !current || current !== previous
      })
      if (DEBUG && targets.length < folders.length) {
        logger.info("[sync] reconcile shallow", this.account.email, `${targets.length}/${folders.length}`)
      }
      if (targets.length === 0) {
        // 只删了文件夹时没有 UID 需要扫，但侧栏必须收到信号重拉清单
        if (foldersRemoved > 0) {
          logger.info("[sync] reconcile " + reason, this.account.email, "folders removed", foldersRemoved)
          this.hooks.emit({
            type: "reconcile",
            accountId: this.account.id,
            added: 0,
            removed: 0,
            moved: 0,
            flags: 0,
            folders: foldersRemoved
          })
        }
        return
      }
      await reconcileFolders(
        {
          accountId: this.account.id,
          accountEmail: this.account.email,
          client: () => this.client,
          stopped: () => this.stopped,
          pendingFlag: (folderId, uid) => this.pendingFlags.has(folderId + ":" + String(uid)),
          fetchBodies: (folderId, items) => this.fetchBodies(folderId, items),
          trackArrivals: (folderId, uids) => this.trackNewMessages(folderId, uids),
          emit: (event) => this.hooks.emit(event)
        },
        {
          folders,
          targets,
          foldersRemoved,
          reason,
          statusOf: (folderId) => this.folderStatus.get(folderId),
          markScanned: (folderIds) => {
            for (const folderId of folderIds) {
              const snapshot = this.folderStatus.get(folderId)
              if (snapshot) {
                this.lastReconcileStatus.set(folderId, snapshot)
                // 落库：下次启动据此判断「服务端没变就跳过深度扫描」
                saveFolderServerSnapshot(folderId, snapshot)
              }
            }
          }
        }
      )
    } catch (error) {
      passError = error instanceof Error ? error.message : String(error)
      logger.error("[sync] reconcile failed", this.account.email, reason, String(error))
    } finally {
      finishSyncPass(passId, { reason }, passError)
      this.reconciling = false
    }
  }

  /** 让 INBOX 保持选中，imapflow 才会自动进入 IDLE 并在新邮件时派发 exists。 */
  private async openInboxForIdle(): Promise<void> {
    const client = this.client
    const inbox = this.inboxFolder()
    if (!client || !inbox) return
    try {
      // 重连/首次进入 IDLE 时带上 QRESYNC 基线：离线期间的删除与已读在 SELECT
      // 阶段就以事件补齐；已经选中的邮箱 imapflow 会忽略这些参数，不会重复 SELECT。
      const facts = getFolderSyncFacts(inbox.id)
      const caps = this.serverCaps(client)
      const options =
        facts?.highestModseq &&
        facts.uidValidity !== null &&
        facts.lastSyncedUid > 0 &&
        caps.qresync
          ? { changedSince: BigInt(facts.highestModseq), uidValidity: BigInt(facts.uidValidity) }
          : undefined
      await client.mailboxOpen(inbox.path, options)
    } catch (error) {
      logger.error("[sync] mailboxOpen inbox failed", String(error))
    }
  }
}