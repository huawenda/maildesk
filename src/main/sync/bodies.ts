import { logger } from "../log"
import type { ImapFlow, MessageStructureObject } from "imapflow"
import type { Folder, SyncEvent } from "@shared/types"
import { getFolder } from "../db/folders"
import { messageIdsByUids } from "../db/messages"
import {
  countMessagesNeedingBody,
  getMessageBodyHtml,
  idsNeedingBody,
  messagesNeedingBody,
  setMessageBody,
  setMessageHtml
} from "../db/message-body"
import { getSettings } from "../db/settings"
import {
  attachmentsFromParts,
  bodyFromParts,
  buildInlineImages,
  collectAttachmentParts,
  collectInlineImages,
  collectTextParts,
  embedCidImages,
  normalizeCid,
  toSnippet
} from "./parse"
import { bodyChunks } from "./body-chunks"

/**
 * 正文同步（从 engine.ts 拆出）：首次同步后的正文补齐、正文分块并发下载、内嵌图嵌入。
 * 连接与进度事件由 engine 注入，模块本身不持有同步状态机。
 */

const BODY_BATCH = 500
/** 一次正文补齐最多换几轮连接：全部 worker 同时断掉时，重新建连继续处理剩下的块。 */
const BODY_PASSES = 3
/**
 * 每块的封数。慢链路上一个块就是一个往返，100 → 200 能把往返数砍一半；
 * 块失败时会自动对半拆开重试，所以不怕单块太大。MAILDESK_BODY_CHUNK 可覆盖。
 */
const BODY_CHUNK = (() => {
  const raw = Number(process.env.MAILDESK_BODY_CHUNK ?? 200)
  if (!Number.isFinite(raw)) return 200
  return Math.min(500, Math.max(20, Math.round(raw)))
})()
/** 单封内嵌图上限（编码尺寸）与整封合计上限；2MB 会卡死整封 2MB+ 的纯图片邮件。 */
const MAX_INLINE_IMAGE = 10 * 1024 * 1024
const MAX_INLINE_TOTAL = 16 * 1024 * 1024

const DEBUG = process.env.MAILDESK_SYNC_DEBUG === "1"
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export interface BodySyncContext {
  accountId: string
  accountEmail: string
  /** 正文链最多几条连接（设置项 bodyConcurrency，1–6，默认 5）。 */
  concurrency(): number
  /** 正文刚落库（供「新邮件自动预取附件」判断附件元数据是否已经可读）。 */
  onBodySaved?(messageId: string): void
  client(): ImapFlow | null
  workerClient(index: number): Promise<ImapFlow | null>
  stopped(): boolean
  emit(event: SyncEvent): void
}

export class BodySync {
  private running = false
  private current?: { done: number; total: number }
  private lastReportAt = 0
  /**
   * 初次同步刚取到的 BODYSTRUCTURE（folderId → uid → 结构）。
   * 正文链按块取结构时优先用这里的，能省掉每块一次结构往返。
   */
  private primed = new Map<string, Map<number, MessageStructureObject>>()

  constructor(private readonly ctx: BodySyncContext) {}

  /** 把刚拿到的结构交给正文链复用；只在「头部刚落地、这批还没正文」时调用。 */
  seed(folderId: string, items: { uid: number; structure?: MessageStructureObject }[]): void {
    const usable = items.filter((item) => item.structure)
    if (usable.length === 0) return
    let map = this.primed.get(folderId)
    if (!map) {
      map = new Map()
      this.primed.set(folderId, map)
    }
    for (const item of usable) map.set(item.uid, item.structure as MessageStructureObject)
    // 上限兜底：正常只有首轮几百条，异常情况（多个账户来回切）别把内存吃光
    let total = 0
    for (const entries of this.primed.values()) total += entries.size
    while (total > 5000) {
      const oldest = this.primed.keys().next().value
      if (oldest === undefined || oldest === folderId) break
      total -= this.primed.get(oldest)?.size ?? 0
      this.primed.delete(oldest)
    }
  }

  /** 供 SyncStatus 快照读取的正文进度（没有任务时为 undefined）。 */
  get progress(): { done: number; total: number } | undefined {
    return this.current
  }

  /**
   * 每真正落库一封正文就推进一次进度（内联、后台、按需都算）。
   * 之前只在整块（最多 200 封）完成后才加一次，块大/链路慢时缺正文数在降、进度条却停在 0。
   */
  private noteBodySaved(): void {
    const current = this.current
    if (!current) return
    current.done += 1
    if (current.done > current.total) current.total = current.done
    const now = Date.now()
    if (now - this.lastReportAt < 150) return
    this.reportBodies()
  }

  private reportBodies(): void {
    const current = this.current
    if (!current) return
    this.lastReportAt = Date.now()
    this.ctx.emit({
      type: "bodies",
      accountId: this.ctx.accountId,
      done: Math.min(current.done, current.total),
      total: current.total
    })
  }
  /**
   * 正文预下载：按 BODYSTRUCTURE 里的 part 号把 text/plain 与 text/html 取回来解码落库。
   * 必须在已持有该文件夹 mailbox lock 时调用。附件二进制不在这里取（仍按需下载）。
   */
  async fetch(
    folderId: string,
    items: { uid: number; structure?: MessageStructureObject }[],
    client: ImapFlow | null = this.ctx.client()
  ): Promise<void> {
    if (!client || items.length === 0) return
    const allIds = messageIdsByUids(folderId, items.map((item) => item.uid))
    // 已经有正文的跳过：重复同步不能覆盖正文，也不能重插附件（会丢已保存的本地路径）
    const pending = idsNeedingBody([...allIds.values()])
    const ids = new Map([...allIds].filter(([, id]) => pending.has(id)))
    if (ids.size === 0) return
    items = items.filter((item) => ids.has(item.uid))
    const byUid = new Map(items.map((item) => [item.uid, item]))
    const groups = new Map<string, { ids: string[]; uids: number[] }>()
    const noText: typeof items = []
    for (const item of items) {
      const parts = collectTextParts(item.structure)
      if (parts.length === 0) {
        noText.push(item)
        continue
      }
      const images = collectInlineImages(item.structure).filter(
        (image) => image.size === null || image.size <= MAX_INLINE_IMAGE
      )
      const ids = [...new Set([...parts.map((part) => part.id), ...images.map((image) => image.part)])]
      const key = ids.join(",")
      let group = groups.get(key)
      if (!group) {
        group = { ids, uids: [] }
        groups.set(key, group)
      }
      group.uids.push(item.uid)
    }
    for (const item of noText) {
      const id = ids.get(item.uid)
      if (!id) continue
      // 结构上没有文本块却带着 html 标记 / 图片：多半是正文块被 filename 或 disposition 判成了附件，
      // 纯图片邮件于是整封空白。先留证据（part、类型、disposition、filename），别让下一次只能靠猜。
      const leaves: string[] = []
      const walk = (node: MessageStructureObject | undefined): void => {
        if (!node) return
        if (node.childNodes?.length) {
          for (const child of node.childNodes) walk(child)
          return
        }
        leaves.push(
          [node.part, node.type, node.disposition, node.dispositionParameters?.filename]
            .filter(Boolean)
            .join("|")
        )
      }
      walk(item.structure)
      logger.warn("[sync] body has no text part", { messageId: id, uid: item.uid, leaves })
      const attachments = attachmentsFromParts(collectAttachmentParts(item.structure), id)
      setMessageBody(id, "", null, false, attachments)
      this.noteBodySaved()
      this.ctx.onBodySaved?.(id)
    }
    for (const group of groups.values()) {
      for (const chunk of bodyChunks(group.uids, byUid)) {
        const bodies = new Map<number, Map<string, Buffer>>()
        for await (const message of client.fetch(chunk.join(","), { bodyParts: group.ids }, { uid: true })) {
          if (typeof message.uid === "number" && message.bodyParts) {
            bodies.set(message.uid, message.bodyParts)
          }
        }
        // 某些服务器/网关会在一次多 part FETCH 里漏掉个别 part（日志里 = missing-part）：
        // 对漏掉的图片单独再要一次，能救回来的就不留到「打开时补图」。
        const missing = new Map<number, Set<string>>()
        for (const uid of chunk) {
          const item = byUid.get(uid)
          if (!item) continue
          const got = bodies.get(uid)
          const parts = new Set<string>()
          for (const image of collectInlineImages(item.structure)) {
            if (image.size !== null && image.size > MAX_INLINE_IMAGE) continue
            if (!got?.has(image.part)) parts.add(image.part)
          }
          if (parts.size > 0) missing.set(uid, parts)
        }
        if (missing.size > 0) {
          const partIds = [...new Set([...missing.values()].flatMap((set) => [...set]))]
          try {
            for await (const message of client.fetch([...missing.keys()].join(","), { bodyParts: partIds }, { uid: true })) {
              if (typeof message.uid !== "number" || !message.bodyParts) continue
              const target = bodies.get(message.uid) ?? new Map<string, Buffer>()
              for (const [part, buffer] of message.bodyParts) target.set(part, buffer)
              bodies.set(message.uid, target)
            }
          } catch (error) {
            logger.warn("[sync] inline image refetch failed", {
              uids: [...missing.keys()],
              parts: partIds,
              error: String(error)
            })
          }
        }
        for (const uid of chunk) {
          const item = byUid.get(uid)
          const id = ids.get(uid)
          if (!item || !id) continue
          const bodyParts = bodies.get(uid) ?? new Map<string, Buffer>()
          const body = bodyFromParts(collectTextParts(item.structure), bodyParts)
          let html = body.html
          if (html) {
            // 内嵌截图：cid: 引用换成本地 data URL，正文里直接可见
            const built = buildInlineImages(item.structure, bodyParts, {
              maxImage: MAX_INLINE_IMAGE,
              maxTotal: MAX_INLINE_TOTAL
            })
            // 纯图片邮件里漏一张就是整封空白：把「为什么跳过」写进日志，免得只能靠猜
            if (built.skipped.length > 0) {
              logger.warn("[sync] inline image skipped", {
                messageId: id,
                uid,
                skipped: built.skipped.length,
                embedded: built.images.size,
                totalBytes: built.totalBytes,
                details: built.skipped.slice(0, 5)
              })
            }
            html = embedCidImages(html, built.images)
          }
          const attachments = attachmentsFromParts(collectAttachmentParts(item.structure), id)
          setMessageBody(
            id,
            body.text,
            html,
            html !== null,
            attachments,
            toSnippet(body.text || html || "")
          )
          this.noteBodySaved()
          this.ctx.onBodySaved?.(id)
        }
      }
    }
  }

  /**
   * 打开邮件时补内嵌图：正文已落库但 HTML 里还剩 `cid:`（当初某张图没取到）。
   * 只更新 body_html，不重写 attachment 表——否则已下载附件的 local_path 会被清空。
   */
  async repairInlineImages(
    uid: number,
    messageId: string,
    structure: MessageStructureObject,
    client: ImapFlow
  ): Promise<boolean> {
    const html = getMessageBodyHtml(messageId)
    if (!html || !/cid:/i.test(html)) return false
    // 只补 HTML 里确实还引用着的 cid：已经嵌入的图不再下载（公司链路实测 138KB/s，
    // 一张 1.5MB 的图要 11s，不能因为漏一张就把整封图重拉一遍）。
    const needed = new Set<string>()
    for (const match of html.matchAll(/cid:([^"'>\s)]+)/gi)) {
      let id = match[1]
      try {
        id = decodeURIComponent(id)
      } catch {
        /* 保留原串 */
      }
      needed.add(normalizeCid(id).toLowerCase())
    }
    if (needed.size === 0) return false
    const images = collectInlineImages(structure).filter(
      (image) =>
        needed.has(image.contentId.toLowerCase()) &&
        (image.size === null || image.size <= MAX_INLINE_IMAGE)
    )
    if (images.length === 0) return false
    const ids = [...new Set(images.map((image) => image.part))]
    const bodyParts = new Map<string, Buffer>()
    try {
      for await (const message of client.fetch(String(uid), { bodyParts: ids }, { uid: true })) {
        if (message.uid !== uid || !message.bodyParts) continue
        for (const [part, buffer] of message.bodyParts) bodyParts.set(part, buffer)
      }
    } catch (error) {
      logger.warn("[sync] inline image repair failed", { messageId, uid, error: String(error) })
      return false
    }
    const built = buildInlineImages(
      structure,
      bodyParts,
      { maxImage: MAX_INLINE_IMAGE, maxTotal: MAX_INLINE_TOTAL },
      needed
    )
    if (built.images.size === 0) {
      logger.warn("[sync] inline image repair empty", {
        messageId,
        uid,
        skipped: built.skipped.slice(0, 5)
      })
      return false
    }
    const next = embedCidImages(html, built.images)
    if (next === html) return false
    setMessageHtml(messageId, next)
    logger.info("[sync] inline image repaired", {
      messageId,
      uid,
      embedded: built.images.size,
      skipped: built.skipped.length
    })
    return true
  }

  /**
   * 正文补齐：库里还没有正文的邮件（最近优先），分批取 BODYSTRUCTURE 再取 part 落库。
   *
   * 慢链路（公司自建 IMAP / VPN）上单连接串行几乎全是排队等网络，Foxmail / Outlook 都是多连接，
   * 所以这里最多开 bodyConcurrency 条会话把同一批切成 BODY_CHUNK 并发下载；服务端拒绝额外
   * 会话时 `ensureWorkerClient` 返回 null，自动退回主连接。`bodyRunning` 保证只有一条链在跑。
   * `bodyPrefetchDays` > 0 时只补最近这些天，更早的邮件点开时走懒加载（单个 part，不扫全箱）。
   */
  async runBackfill(): Promise<void> {
    if (this.running) return
    this.running = true
    try {
      const days = getSettings().bodyPrefetchDays
      const initial = countMessagesNeedingBody(this.ctx.accountId, days)
      if (initial === 0) return
      this.current = { done: 0, total: initial }
      this.lastReportAt = 0
      this.reportBodies()
      const finish = () => {
        const current = this.current
        if (current) {
          // 收尾再按库里的真实缺口校准一次 total，避免结束态出现 done < total
          const remaining = countMessagesNeedingBody(this.ctx.accountId, days)
          current.total = Math.max(current.done, current.done + remaining)
        }
        logger.info("[sync] body backfill done", this.ctx.accountEmail)
        this.current = undefined
        this.ctx.emit({
          type: "bodies",
          accountId: this.ctx.accountId,
          done: current?.done ?? 0,
          total: current?.total ?? 0,
          finished: true
        })
      }
      while (!this.ctx.stopped()) {
        const candidates = messagesNeedingBody(this.ctx.accountId, BODY_BATCH, days)
        if (candidates.length === 0) {
          finish()
          return
        }
        const byFolder = new Map<string, { id: string; uid: number }[]>()
        for (const item of candidates) {
          const list = byFolder.get(item.folderId) ?? []
          list.push({ id: item.id, uid: item.uid })
          byFolder.set(item.folderId, list)
        }
        let processed = 0
        for (const [folderId, list] of byFolder) {
          if (this.ctx.stopped()) break
          const folder = getFolder(folderId)
          if (!folder) continue
          // 查询已经按账户过滤；这里再兜一层，避免任何路径把别的账户的箱子拿到本连接上开
          if (folder.accountId !== this.ctx.accountId || !folder.enabled) continue
          processed += await this.download(folder, list)
        }
        // 一封也没处理（网络/服务器拒绝）就停下，别在启动时空转
        if (processed === 0) {
          finish()
          return
        }
        // 每轮结束按真实缺口刷新 total：首次同步期间还在不断落新邮件头，总量会跟着上调，
        // 保证 done / total 始终对得上（done = 本次已落库，total = done + 当前仍缺）。
        const remaining = countMessagesNeedingBody(this.ctx.accountId, days)
        if (this.current) {
          this.current.total = Math.max(this.current.done, this.current.done + remaining)
          this.reportBodies()
        }
        // 这一批的摘要已经随正文写库：让列表重拉一次（added 为 0，不触发通知气泡）
        this.ctx.emit({
          type: "messages",
          accountId: this.ctx.accountId,
          folderId: "",
          added: 0,
          bodiesDone: true
        })
        await sleep(120)
      }
      finish()
    } finally {
      this.running = false
      this.current = undefined
    }
  }

  /** 后台正文链的懒启动入口：首次同步、历史回溯、增量同步都可能把正文让给它。 */
  kick(): void {
    if (this.running || this.ctx.stopped()) return
    void this.runBackfill().catch((error) => logger.error("[sync] body backfill failed", String(error)))
  }

  /**
   * 一个文件夹的缺正文邮件切成若干块，交给最多 bodyConcurrency 条连接并行下载。
   * 进度由 `fetch` 里每封落库时经 `noteBodySaved` 推进，不再等整块结束。
   */
  private async download(
    folder: Folder,
    list: { id: string; uid: number }[]
  ): Promise<number> {
    type Chunk = { uids: number[]; tries: number }
    const chunks: Chunk[] = []
    for (let offset = 0; offset < list.length; offset += BODY_CHUNK) {
      chunks.push({ uids: list.slice(offset, offset + BODY_CHUNK).map((item) => item.uid), tries: 0 })
    }
    const startedAt = Date.now()
    let processed = 0
    /** 失败的块：对半拆开后重排，最多重试两次；拆小能让慢链路/大块超时更容易过去 */
    const requeue = (chunk: Chunk) => {
      if (chunk.tries >= 2) {
        logger.warn("[sync] body chunk dropped", folder.path, { messages: chunk.uids.length })
        return
      }
      const tries = chunk.tries + 1
      if (chunk.uids.length > 20) {
        const mid = Math.ceil(chunk.uids.length / 2)
        chunks.push({ uids: chunk.uids.slice(0, mid), tries }, { uids: chunk.uids.slice(mid), tries })
      } else {
        chunks.push({ uids: chunk.uids, tries })
      }
    }
    const work = async (client: ImapFlow) => {
      while (chunks.length > 0 && !this.ctx.stopped()) {
        const chunk = chunks.shift()
        if (!chunk) return
        try {
          const count = await this.downloadBodyChunk(client, folder, chunk.uids)
          if (count > 0) processed += count
        } catch (error) {
          logger.error("[sync] body chunk failed", folder.path, String(error))
          requeue(chunk)
          // 连接已经断了就别拿着它继续排队，剩下的块让别的连接接
          if (!client.usable) return
        }
      }
    }
    // 弱网下所有 worker 可能同时被网关掐断：换一轮新连接继续处理剩下的块，
    // 而不是把「一封都没下」直接当成结束（否则正文链会停在半路等下次启动）。
    for (let pass = 0; pass < BODY_PASSES && chunks.length > 0 && !this.ctx.stopped(); pass += 1) {
      const clients = await this.clientsFor()
      if (clients.length === 0) break
      await Promise.all(clients.map((client) => work(client)))
    }
    if (chunks.length > 0 && !this.ctx.stopped()) {
      logger.warn("[sync] body chunks left", folder.path, { messages: chunks.reduce((sum, chunk) => sum + chunk.uids.length, 0) })
    }
    if (DEBUG) {
      logger.info("[sync] body batch", folder.path, {
        messages: list.length,
        fetched: processed,
        ms: Date.now() - startedAt
      })
    }
    return processed
  }

  /**
   * 取一块邮件的结构，再按 part 号取正文与内嵌图。
   * 初次同步刚拿到的 BODYSTRUCTURE 会被 `seed()` 暂存，这里优先用掉，省一次结构往返。
   */
  private async downloadBodyChunk(client: ImapFlow, folder: Folder, uids: number[]): Promise<number> {
    const lock = await client.getMailboxLock(folder.path)
    try {
      const primed = this.primed.get(folder.id)
      const items: { uid: number; structure?: MessageStructureObject }[] = []
      const missing: number[] = []
      for (const uid of uids) {
        const structure = primed?.get(uid)
        if (structure) items.push({ uid, structure })
        else missing.push(uid)
      }
      if (primed) for (const uid of uids) primed.delete(uid)
      if (missing.length > 0) {
        for await (const message of client.fetch(missing.join(","), { bodyStructure: true }, { uid: true })) {
          if (typeof message.uid === "number") {
            items.push({ uid: message.uid, structure: message.bodyStructure })
          }
        }
      }
      if (items.length === 0) return 0
      await this.fetch(folder.id, items, client)
      return items.length
    } finally {
      lock.release()
    }
  }

  /** 正文下载用的连接：主连接 + 若干条只下载的会话；拿不到额外会话就少开几条。 */
  private async clientsFor(): Promise<ImapFlow[]> {
    const clients: ImapFlow[] = []
    const main = this.ctx.client()
    if (main) clients.push(main)
    for (let index = 0; clients.length < this.ctx.concurrency(); index += 1) {
      if (clients.length === 0) return []
      const worker = await this.ctx.workerClient(index)
      if (!worker) break
      clients.push(worker)
    }
    return clients
  }
}