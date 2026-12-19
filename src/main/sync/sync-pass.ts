/**
 * 单个文件夹的一轮同步（SELECT → 计划 → FETCH → 落库 → 正文内联/后台接力）。
 * 串行队列、状态机、进度对象、正文链与事件由 SyncEngine 通过 `SyncPassContext` 注入。
 */
import type { ImapFlow, MessageStructureObject } from "imapflow"
import type { Account, Folder, SyncEvent, SyncMode, SyncState } from "@shared/types"
import { logger } from "../log"
import { getFolder, resetBackfillUid, updateFolderCounts, updateFolderCursor } from "../db/folders"
import {
  countFolder,
  resetFolderAfterUidValidity,
  saveIncomingWithCarry,
  type IncomingMessage
} from "../db/messages"
import {
  clearFolderSyncError,
  finishSyncPass,
  getFolderSyncFacts,
  resetFolderSyncFacts,
  setFolderHighestModseq,
  setFolderLastError,
  setFolderScan,
  startSyncPass
} from "../db/sync-state"
import { planPass, toStoredMode } from "./plan"
import { toIncoming } from "./parse"

const DEBUG = Boolean(process.env.MAILDESK_SYNC_DEBUG)
const BATCH_SIZE = 50
/** 增量同步最多这么多封时顺手把正文取回来（正常收信）；超过就交给后台正文链。 */
const INLINE_BODY_LIMIT = 150
/**
 * 单个文件夹中途断流时的重试次数（不含首次）。
 */
const FOLDER_RETRIES = 3
/** 值得直接重试的错误（其它错误如权限/文件夹不存在重试也没用）。 */
const TRANSIENT_ERROR = /timeout|socket|connection|closed|close|bye|eof|econn|epipe|etimedout|network|unavailable|not available/i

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

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export interface SyncPassContext {
  account: Account
  client(): ImapFlow | null
  stopped(): boolean
  setState(state: SyncState, patch?: { folder?: string; error?: string }): void
  emit(event: SyncEvent): void
  setProgress(progress: { folder: string; fetched: number; total: number } | undefined): void
  serverCaps(client: ImapFlow): { qresync: boolean; condstore: boolean }
  firstSyncActive(): boolean
  setServerCount(folderId: string, count: number): void
  forgetReconcileSnapshot(folderId: string): void
  markFolderSynced(folderId: string): void
  fetchChangedFlags(folder: Folder, changedSince: string): Promise<number>
  trackNewMessages(folderId: string, uids: number[]): void
  fetchBodies(
    folderId: string,
    items: { uid: number; structure?: MessageStructureObject }[],
    client?: ImapFlow | null
  ): Promise<void>
  seedBodies(folderId: string, items: { uid: number; structure?: MessageStructureObject }[]): void
  kickBodyBackfill(): void
}

export async function syncFolder(
  ctx: SyncPassContext,
  folder: Folder,
  limit: number,
  quiet = false
): Promise<number> {
  let current = folder
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await syncFolderOnce(ctx, current, limit, quiet)
    } catch (error) {
      if (ctx.stopped() || !ctx.client()?.usable) throw error
      const message = error instanceof Error ? error.message : String(error)
      if (attempt >= FOLDER_RETRIES || !TRANSIENT_ERROR.test(message)) throw error
      logger.warn("[sync] folder retry", ctx.account.email, current.path, attempt + 1, message)
      await sleep(Math.min(1_000 * 2 ** attempt, 8_000))
      // 重试前重新读库：断掉的那一轮可能已经把前几批写进去、游标往前推了
      current = getFolder(folder.id) ?? current
    }
  }
}

export async function syncFolderOnce(
  ctx: SyncPassContext,
  folder: Folder,
  limit: number,
  quiet = false
): Promise<number> {
  const client = ctx.client()
  if (!client) return 0
  // quiet 用于兜底轮询：不把状态灯切到「正在同步」，否则每分钟闪一次
  if (!quiet) ctx.setState("selecting", { folder: folder.path })
  // DEBUG 下把「选中 / 取头部 / 落库」的耗时分别打出来，慢链路先看是哪一段
  const startedAt = Date.now()
  // QRESYNC 只在 SELECT 时生效：有基线才带 changedSince，没有就让服务端做普通 SELECT。
  const persisted = getFolderSyncFacts(folder.id)
  const caps = ctx.serverCaps(client)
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
    ctx.setServerCount(folder.id, Number(mailbox.exists ?? 0))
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
      ctx.forgetReconcileSnapshot(folder.id)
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
      accountId: ctx.account.id,
      folderId: folder.id,
      kind: plan.mode === "bootstrap" ? "bootstrap" : "delta",
      mode: passMode
    })
    // noop / reset 没有可取的区间：用 from=1、highest=0 保证不会触发 "0:*"
    const from = "from" in plan ? plan.from : 1
    const highest = "to" in plan ? plan.to : 0
    const expected = "expected" in plan ? plan.expected : 0
    if (DEBUG) {
      logger.info("[sync] plan", ctx.account.email, folder.path, plan.mode, {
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
      if (!quiet) ctx.setState("fetching", { folder: folder.path })
      ctx.setProgress({ folder: folder.path, fetched: 0, total: expected })
      ctx.emit({ type: "progress", accountId: ctx.account.id, folder: folder.path, fetched: 0, total: expected })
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
        // 服务端实际封数可能比计划估算多（UID 空洞/新到邮件），total 只升不降且不小于 fetched
        const total = Math.max(expected, fetched)
        ctx.setProgress({ folder: folder.path, fetched, total })
        ctx.emit({ type: "progress", accountId: ctx.account.id, folder: folder.path, fetched, total })
        batch = []
      }
      for await (const message of client.fetch(from + ":*", FETCH_QUERY, { uid: true })) {
        if (ctx.stopped()) break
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
        ctx.setProgress({ folder: folder.path, fetched, total: fetched })
        ctx.emit({ type: "progress", accountId: ctx.account.id, folder: folder.path, fetched, total: fetched })
      }
    }

    // CONDSTORE 回退：QRESYNC 的 changed/vanished 已由 SELECT 期间的事件送达；
    // 只有 CONDSTORE 时显式拉一次 CHANGEDSINCE，补齐旧邮件上的已读/星标变化。
    if (plan.mode === "delta-condstore") {
      await ctx.fetchChangedFlags(folder, plan.changedSince)
    }

    // 光标先推进再取正文：头部落库后即使正文失败，下一轮 bodyBackfillLoop 也会按
    // idsNeedingBody 补回来，不至于让整个文件夹卡在「没同步完」。
    updateFolderCursor(folder.id, {
      uidValidity,
      uidNext,
      lastSyncedUid: maxUid
    })
    // 事实只在本次 SELECT/FETCH 成功后推进；中途失败时下轮仍用旧 modseq 重试。
    setFolderHighestModseq(folder.id, mailbox.highestModseq != null ? String(mailbox.highestModseq) : null)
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
    if (added > 0) ctx.emit({ type: "messages", accountId: ctx.account.id, folderId: folder.id, added })
    if (added > 0 && incremental) {
      ctx.trackNewMessages(folder.id, bodyItems.map((item) => item.uid))
    }
    if (bodyItems.length > 0) {
      // 首次同步只给收件箱内联正文：其他文件夹的几百封正文交给后台链，
      // 否则「收件箱已可读」会被后续文件夹的正文拖住（2026-12-14）
      const inline = bodyItems.length <= INLINE_BODY_LIMIT && (!ctx.firstSyncActive() || folder.role === "inbox")
      if (inline) {
        // 正常收信（几封到几十封）顺手在同一把 lock 里把正文取回来，点开时不再请求服务器
        await ctx.fetchBodies(folder.id, bodyItems)
        // 摘要已经写进库，补一个刷新信号（added 为 0，不触发通知气泡）
        ctx.emit({
          type: "messages",
          accountId: ctx.account.id,
          folderId: folder.id,
          added: 0,
          bodiesDone: true
        })
      } else {
        // 首次同步 / 一次几百封：几百个正文在慢链路上能卡几十秒，别挡在「已同步」和下一个文件夹前面。
        // 交给后台正文链（多连接并行），列表先可用；刚拿到的 BODYSTRUCTURE 一并塞过去。
        ctx.seedBodies(folder.id, bodyItems)
        // 首次同步的 inbox / folders 阶段先不启动正文链（2026-12-19）：正文与文件夹头部同时跑
        // 会抢带宽，worker 连不上时还会和主连接抢 mailbox lock，让文件夹头部进度看起来卡住；
        // 等 folders 阶段结束进入 backfill，由 startBackfill → bodyBackfillLoop 统一开始补正文。
        if (!ctx.firstSyncActive()) ctx.kickBodyBackfill()
      }
    }
    ctx.markFolderSynced(folder.id)
    return added
  } catch (error) {
    closePass(error instanceof Error ? error.message : String(error))
    throw error
  } finally {
    closePass()
    lock.release()
  }
}
