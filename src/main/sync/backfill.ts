/**
 * 历史回溯与后台维护：旧数据修补（摘要 / body_bytes / 附件标记 / 收件人姓名）、
 * 缺正文补齐，以及按批往前翻历史头部（逐步把整箱铺满本地）。
 */
import type { ImapFlow } from "imapflow"
import type { Account, Folder, SyncEvent } from "@shared/types"
import { logger } from "../log"
import {
  countFolder,
  oldestUid,
  saveIncomingWithCarry,
  type IncomingMessage
} from "../db/messages"
import {
  messagesMissingBodyBytes,
  messagesMissingSnippet,
  setMessageBodyBytes,
  setSnippet
} from "../db/message-body"
import { clearFolderCarry } from "../db/carry"
import { updateBackfillUid, updateFolderCounts, listFolders } from "../db/folders"
import { toIncoming, toSnippet } from "./parse"

const BATCH_SIZE = 50
/**
 * 历史回溯每批的封数（只带 BODYSTRUCTURE 的头部，约 1-3KB/封）。
 * 慢链路上一个批次就是一个往返，200 → 500 能把翻完整个邮箱的往返数砍掉六成。
 */
const BACKFILL_BATCH = 500
const STRUCTURE_QUERY = {
  envelope: true,
  flags: true,
  internalDate: true,
  size: true,
  bodyStructure: true,
  headers: ["to", "cc"]
}
/** 历史回溯同样要结构：正文预下载靠它找 part。 */
const HEADER_QUERY = STRUCTURE_QUERY

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export interface BackfillOptions {
  account: Account
  stopped(): boolean
  client(): ImapFlow | null
  emit(event: SyncEvent): void
  track(promise: Promise<void>): Promise<void>
  markFolderSynced(folderId: string): void
  setServerCount(folderId: string, count: number): void
  syncCutoff(): number | null
  refreshAttachmentFlags(): Promise<void>
  refreshRecipientNames(): Promise<void>
  bodyBackfillLoop(): Promise<void>
  kickBodyBackfill(): void
}

export class BackfillController {
  running = false
  progress: { folderId: string; done: number; total: number } | null = null
  private doneHook: (() => void) | null = null

  constructor(private readonly opts: BackfillOptions) {}

  /**
   * 后台把历史邮件补齐（PRD FR-05.2）。只取头部，一批 500 封一个 IMAP 往返；
   * 不占同步队列——每批单独拿 mailbox lock，用户点同步时能插进来。
   *
   * 两笔历史修正（附件标记、收件人姓名）也放在这里：它们只服务旧数据，修不修都不影响
   * 新邮件，没理由挡在「已同步」和 IDLE 前面。
   */
  start(onDone?: () => void): void {
    if (onDone) this.doneHook = onDone
    if (this.running || this.opts.stopped()) return
    // 连上账户就把邮箱里的邮件下载到本地；账户设了回溯边界时只翻到该边界（不做渐进式）
    logger.info("[sync] backfill start", this.opts.account.email)
    this.running = true
    // 顺序：修历史数据 → 先把已有的缺正文补齐（最近优先）→ 再往前翻历史头部。
    // 历史批次的正文由 backfillBatch 里的 kickBodyBackfill() 接力，正文链始终走后台，不挡「已同步」。
    const task = this.backgroundUpkeep()
      .then(() => this.loop())
      .catch((error) => logger.error("[sync] backfill failed", String(error)))
      .finally(() => {
        this.running = false
        // 首次同步的阶段推进放在这里：回溯真的跑完才算 ready
        const hook = this.doneHook
        this.doneHook = null
        try {
          hook?.()
        } catch (error) {
          logger.error("[sync] first sync finish failed", String(error))
        }
      })
    this.opts.track(task)
  }

  /** 后台维护链：本地摘要 → 一次性历史修正 → 缺正文补齐。都是串行的，做得慢也不影响收新信。 */
  private async backgroundUpkeep(): Promise<void> {
    this.repairSnippets()
    await this.repairBodyBytes()
    await this.opts.refreshAttachmentFlags()
    await this.opts.refreshRecipientNames()
    await this.opts.bodyBackfillLoop()
  }

  /**
   * 历史邮件还没写 `body_bytes`（迁移 v24 之前落库的）：分批回填，供邮箱管理统计占用。
   * 每批 50 封、批间让出事件循环，避免一次性读几百 MB 正文。
   */
  private async repairBodyBytes(): Promise<void> {
    for (let round = 0; round < 400; round += 1) {
      const rows = messagesMissingBodyBytes(this.opts.account.id, 50)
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

  private async loop(): Promise<void> {
    let idleRounds = 0
    while (!this.opts.stopped()) {
      const folder = this.nextFolder()
      if (!folder) {
        logger.info("[sync] backfill done", this.opts.account.email)
        return
      }
      let progressed = false
      try {
        progressed = await this.batch(folder)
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
  private nextFolder(): Folder | undefined {
    const folders = listFolders(this.opts.account.id).filter((folder) => folder.enabled)
    for (const folder of folders) {
      // 游标为 0 表示已经翻到最底；null 表示还没开始，用当前最小 UID 当起点
      if (folder.backfillUid !== null && folder.backfillUid < 1) continue
      if (folder.backfillUid === null && oldestUid(folder.id) === null) continue
      return folder
    }
    return undefined
  }

  /** 往前拉一批头部，返回是否真的有进展（false = 这个文件夹到底了）。 */
  private async batch(folder: Folder): Promise<boolean> {
    const client = this.opts.client()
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
      this.opts.setServerCount(folder.id, serverTotal)
      // 本地已经一封不差，直接把这箱标成翻完，不必再走一遍 UID 空间
      if (serverTotal > 0 && local >= serverTotal) {
        updateBackfillUid(folder.id, 0)
        // 本地已经一封不差：carry 里剩下的都是服务器上已不存在的旧邮件
        clearFolderCarry(folder.id)
        this.progress = null
        this.opts.markFolderSynced(folder.id)
        this.opts.emit({
          type: "backfill",
          accountId: this.opts.account.id,
          folderId: folder.id,
          folder: folder.path,
          done: local,
          total: serverTotal,
          finished: true
        })
        return true
      }
      // 正在补这箱：即使中途快照也能显示进度
      this.progress = {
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
      const cutoff = this.opts.syncCutoff()
      let hitCutoff = false
      for await (const message of client.fetch(from + ":" + to, HEADER_QUERY, { uid: true })) {
        if (this.opts.stopped()) break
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
      this.opts.kickBodyBackfill()
      // 不管这批有没有命中（UID 空洞），游标都要往前推，否则会卡在同一段死循环；
      // 到了账户的同步范围边界就直接标成翻完，不再扫更早的 UID
      updateBackfillUid(folder.id, hitCutoff ? 0 : from - 1)
      const done = countFolder(folder.id)
      updateFolderCounts(folder.id, done)
      const finished = hitCutoff || from <= 1 || (serverTotal > 0 && done.total >= serverTotal)
      if (finished) clearFolderCarry(folder.id)
      this.progress = finished
        ? null
        : { folderId: folder.id, done: done.total, total: Math.max(serverTotal, done.total) }
      this.opts.markFolderSynced(folder.id)
      this.opts.emit({
        type: "backfill",
        accountId: this.opts.account.id,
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
}
