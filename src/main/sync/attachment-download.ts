import { logger } from "../log"
/**
 * 附件下载与预取（从 engine.ts 拆出）。
 *
 * 只负责「按 part 流式落盘 + 去重 + 取消 + 预取」，连接与状态由 engine 通过回调注入，
 * 因此这里看不到同步状态机，也不需要知道文件夹刷新/回溯。
 */
import type { ImapFlow } from "imapflow"
import { PassThrough } from "node:stream"
import { rm } from "node:fs/promises"
import type { Attachment, AttachmentProgress, AttachmentStateEvent } from "@shared/types"
import { getAttachment, getMessageAttachments } from "../db/messages"
import { getMessageLocator } from "../db/message-body"
import { getFolder } from "../db/folders"
import { getSettings } from "../db/settings"
import { clearAttachmentCached, setAttachmentCached } from "../db/attachments"
import {
  attachmentCachePath,
  cachedFile,
  pruneAttachmentCacheSoon,
  streamToFile,
  touchCacheFile,
  type CachedAttachment
} from "../attachments"
import { writeEmptyFile } from "../attachments-fs"
import { collectAttachmentParts } from "./parse"
import { shouldFinalizeCompletePayload } from "./attachment-tail"

const DEBUG = process.env.MAILDESK_SYNC_DEBUG === "1"

/**
 * 每次 IMAP 部分取回（`BODY[part]<start.length>`）的窗口大小。
 *
 * 旧值 32MB 在普通链路上最快，但公司网关常按「单次响应时长」掐流（实测 138KB/s × 90s ≈ 12MB，
 * 24.5MB 的附件每次都在一半停住、连接不断但不再吐字节）。窗口改成 2MB 后，每次请求约 15s，
 * 远低于网关阈值；失败重试时还会对半缩小（见 run()），不需要重新编译就能用环境变量调。
 * 2MB 在 50MB 附件上是 25 次往返，比 64KB 的 800 次省得多。
 */
const ATTACHMENT_CHUNK = (() => {
  const raw = Number(process.env.MAILDESK_ATTACHMENT_CHUNK ?? 2 * 1024 * 1024)
  if (!Number.isFinite(raw)) return 2 * 1024 * 1024
  return Math.min(8 * 1024 * 1024, Math.max(256 * 1024, Math.round(raw)))
})()
/** 重试时窗口最小缩到多少：再小就全是往返开销了。 */
const ATTACHMENT_CHUNK_MIN = 256 * 1024

/** 服务器半路不吐数据时别无限等。 */
const ATTACHMENT_STALL_MS = 60_000
/** 一段 part 最多尝试几次（含首次，即首次 + 4 次重试，退避 1s / 2s / 4s / 8s）。 */
const ATTACHMENT_RETRIES = 5
/** 值得整段重下的错误；权限/附件不存在这类重试也没用。 */
const ATTACHMENT_TRANSIENT =
  /timeout|socket|connection|closed|close|bye|eof|econn|epipe|etimedout|network|unavailable|stalled/i
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export interface AttachmentDownloadContext {
  client(): ImapFlow | null
  ensureConnected(): Promise<void>
  workerClient(): Promise<ImapFlow | null>
  stopped(): boolean
  /** 状态广播（附件管理页就地更新）；预取也会发。 */
  emitState(event: AttachmentStateEvent): void
  /** 预取进度（带 source: "prefetch"），复用 attachments:progress 通道。 */
  emitProgress(progress: AttachmentProgress): void
  /** 消息行是否还在：清空/删除账户期间下载可能刚好完成，不能再把缓存写回来。 */
  messageExists(messageId: string): boolean
}

interface DownloadJob {
  promise: Promise<CachedAttachment | null>
  listeners: Set<(loaded: number, total: number | null) => void>
  messageId: string
  source: "manual" | "prefetch"
  /** 取消标记挂在任务上：重试退避 sleep 期间也能被 cancel() 打断 */
  canceled: boolean
  /** 是否已经广播过进行中状态；终态（cached / error / canceled）只需发一次 */
  announced: boolean
  /** 正在收的流中止函数（仅 downloadAttempt 期间有值） */
  abort: (() => void) | null
}

export class AttachmentDownloader {
  private readonly jobs = new Map<string, DownloadJob>()

  constructor(private readonly ctx: AttachmentDownloadContext) {}

  /**
   * 按需下载单个附件：解析正文时已经记下 part 号就直接取那一段，省掉一次结构查询。
   * 缓存优先 + 流式落盘；同一附件被预取和手动保存同时触发时共用一次下载。
   */
  download(
    messageId: string,
    attachmentId: string,
    onProgress?: (loaded: number, total: number | null) => void,
    source: "manual" | "prefetch" = "manual",
    workerOnly = false
  ): Promise<CachedAttachment | null> {
    const existing = this.jobs.get(attachmentId)
    if (existing) {
      if (onProgress) existing.listeners.add(onProgress)
      return existing.promise
    }
    const listeners = new Set<(loaded: number, total: number | null) => void>()
    if (onProgress) listeners.add(onProgress)
    // 先建任务壳再挂 promise：cancel() 会把它从 jobs 摘掉，旧任务的 finally 不能误删新任务
    const job: DownloadJob = {
      promise: Promise.resolve(null as CachedAttachment | null),
      listeners,
      messageId,
      source,
      canceled: false,
      announced: false,
      abort: null
    }
    job.promise = this.run(job, attachmentId, workerOnly).finally(() => {
      if (this.jobs.get(attachmentId) === job) this.jobs.delete(attachmentId)
    })
    this.jobs.set(attachmentId, job)
    return job.promise
  }

  /**
   * 新邮件自动预取；返回整封结果供调用方决定是否重试：
   * - failed：有附件下载失败 / 拿不到 worker 连接；
   * - skipped：有附件超过大小上限被跳过（等设置变化后再试）；
   * - disabled：设置里关了自动下载。
   */
  async prefetch(
    messageId: string,
    options: { workerOnly?: boolean; skipAttachmentIds?: string[] } = {}
  ): Promise<{ failed: boolean; skipped: boolean; disabled: boolean }> {
    const settings = getSettings()
    if (!settings.attachmentPrefetch) return { failed: false, skipped: false, disabled: true }
    const skip = new Set(options.skipAttachmentIds ?? [])
    // 0 / 非法值 = 无上限（服务器单附件最大 40 MB，实际等同 40 MB）
    const raw = Number(settings.attachmentPrefetchMaxMb)
    const limitMb = Number.isFinite(raw) && raw > 0 ? Math.min(raw, 1024) : 0
    const maxBytes = limitMb > 0 ? limitMb * 1024 * 1024 : Number.POSITIVE_INFINITY
    let attachments: Attachment[]
    try {
      attachments = getMessageAttachments(messageId)
    } catch {
      return { failed: false, skipped: false, disabled: false }
    }
    let failed = false
    let skipped = false
    for (const item of attachments) {
      if (this.ctx.stopped()) return { failed, skipped, disabled: false }
      // 用户删过本地副本的附件不再自动下载
      if (skip.has(item.id)) continue
      // 上限按单个附件算：视频/镜像这类大文件不该因为打开一封邮件就吃掉几百 MB 流量
      if ((item.size ?? 0) > maxBytes) {
        skipped = true
        continue
      }
      try {
        const result = await this.download(
          messageId,
          item.id,
          (loaded, total) =>
            this.ctx.emitProgress({ attachmentId: item.id, loaded, total, source: "prefetch" }),
          "prefetch",
          options.workerOnly ?? false
        )
        if (!result) failed = true
      } catch (error) {
        failed = true
        logger.error("[sync] attachment prefetch failed", messageId, String(error))
      }
    }
    return { failed, skipped, disabled: false }
  }

  /** 取消正在进行的附件下载（下载管理器 / 删除本地副本用）；重试退避期间也能取消。 */
  cancel(attachmentId: string): boolean {
    const job = this.jobs.get(attachmentId)
    if (!job) return false
    job.canceled = true
    job.abort?.()
    // 取消后立刻允许重试：把任务表里的旧 promise 摘掉，否则重试会复用这条即将返回 null 的任务
    this.jobs.delete(attachmentId)
    this.finishCanceled(job, attachmentId)
    return true
  }

  /** 引擎停止 / 删除账户时终止全部任务，避免下载管理器里留下永远「下载中」的行。 */
  /** 等当前在途下载任务全部结束（停机 / 删账户时用）；只等快照，不等新任务。 */
  async whenIdle(): Promise<void> {
    const jobs = [...this.jobs.values()].map((job) => job.promise)
    if (jobs.length === 0) return
    await Promise.allSettled(jobs)
  }

  cancelAll(): void {
    for (const attachmentId of [...this.jobs.keys()]) this.cancel(attachmentId)
  }

  /** 只对已经广播过进行中的任务补发 canceled；未开始的静默任务不发事件。 */
  private finishCanceled(job: DownloadJob, attachmentId: string): void {
    if (!job.announced) return
    job.announced = false
    this.ctx.emitState({
      attachmentId,
      messageId: job.messageId,
      status: "canceled",
      source: job.source
    })
  }

  private async run(
    job: DownloadJob,
    attachmentId: string,
    workerOnly: boolean
  ): Promise<CachedAttachment | null> {
    const { messageId, listeners, source } = job
    const locator = getMessageLocator(messageId)
    const folder = getFolder(locator.folderId)
    const attachment = getAttachment(attachmentId)
    if (!folder || !attachment) return null
    const name = attachment.filename ?? "附件"
    const target = attachmentCachePath(messageId, attachmentId, name)
    if (job.canceled || this.ctx.stopped()) {
      this.finishCanceled(job, attachmentId)
      return null
    }
    if (await cachedFile(target)) {
      await touchCacheFile(target)
      if (job.canceled) {
        this.finishCanceled(job, attachmentId)
        return null
      }
      // 下载期间邮件可能已被清空/删除：落盘完成后再核一次，避免把缓存目录重新建回来
      if (!this.ctx.messageExists(messageId)) {
        await rm(target, { force: true }).catch(() => undefined)
        return null
      }
      setAttachmentCached(attachmentId, Date.now())
      this.ctx.emitState({ attachmentId, messageId, status: "cached", source, path: target })
      const size = Number(attachment.size ?? 0)
      for (const listener of listeners) listener(size, size || null)
      return { filename: name, mime: attachment.mime, path: target }
    }

    // 0 字节附件：没有内容需要从服务器取。QQ 企业邮 / 个别 Exchange 网关对空 part 的
    // `BODY[part]` 会返回 NIL 或省略该段，imapflow 的 download() 因此返回 {}（无 content），
    // 旧逻辑直接当失败，界面立刻标「失败」。这里直接原子落一个空文件并走缓存完成链路。
    if (attachment.size === 0) {
      if (job.canceled || this.ctx.stopped()) {
        this.finishCanceled(job, attachmentId)
        return null
      }
      await writeEmptyFile(target)
      if (job.canceled) {
        await rm(target, { force: true }).catch(() => undefined)
        this.finishCanceled(job, attachmentId)
        return null
      }
      if (!this.ctx.messageExists(messageId)) {
        await rm(target, { force: true }).catch(() => undefined)
        return null
      }
      setAttachmentCached(attachmentId, Date.now())
      this.ctx.emitState({ attachmentId, messageId, status: "cached", source, path: target })
      for (const listener of listeners) listener(0, 0)
      return { filename: name, mime: attachment.mime, path: target }
    }

    // 弱网/公司网关会在一段 part 中途断流：整段重下，最多尝试 ATTACHMENT_RETRIES 次。
    // 断点续传要自己拼 BODY[part]<offset.length>，这里优先保证「一定能下完」；
    // 每次失败后把取回窗口对半缩小——网关按响应时长掐流时，小窗口能绕过去。
    let lastError: unknown
    let chunkSize = ATTACHMENT_CHUNK
    for (let attempt = 0; attempt < ATTACHMENT_RETRIES; attempt += 1) {
      if (job.canceled || this.ctx.stopped()) {
        this.finishCanceled(job, attachmentId)
        return null
      }
      try {
        return await this.downloadAttempt(job, attachmentId, folder, locator.uid, attachment, target, chunkSize, workerOnly)
      } catch (error) {
        lastError = error
        if (job.canceled || this.ctx.stopped()) {
          this.finishCanceled(job, attachmentId)
          return null
        }
        const message = error instanceof Error ? error.message : String(error)
        const transient = ATTACHMENT_TRANSIENT.test(message)
        if (!transient || attempt >= ATTACHMENT_RETRIES - 1) {
          job.announced = false
          this.ctx.emitState({
            attachmentId,
            messageId,
            status: "error",
            source,
            error: message
          })
          throw error
        }
        const nextChunk = Math.max(ATTACHMENT_CHUNK_MIN, Math.floor(chunkSize / 2))
        logger.warn(
          "[sync] attachment retry",
          attachmentId,
          attempt + 1,
          "/",
          ATTACHMENT_RETRIES,
          message,
          { chunkSize, nextChunk }
        )
        chunkSize = nextChunk
        // 让界面上的百分比回到 0，避免重试时停在上一轮的 90%
        for (const listener of listeners) listener(0, attachment.size ?? null)
        this.ctx.emitState({
          attachmentId,
          messageId,
          status: source === "prefetch" ? "prefetching" : "downloading",
          source
        })
        await sleep(Math.min(1_000 * 2 ** attempt, 8_000))
      }
    }
    throw lastError
  }

  /** 一次完整的 part 下载；失败由 `run()` 决定是否重试。 */
  private async downloadAttempt(
    job: DownloadJob,
    attachmentId: string,
    folder: { path: string },
    uid: number,
    attachment: Attachment,
    target: string,
    chunkSize: number,
    workerOnly: boolean
  ): Promise<CachedAttachment | null> {
    const { messageId, listeners, source } = job
    await this.ctx.ensureConnected()
    // 附件走独立连接：不排在正文补齐/历史回溯那条串行队列后面。
    // 自动预取（收到新邮件时）只用 worker：调用方可能正握着主连接的文件夹锁，
    // 回退到主连接会自己等自己的锁。
    const worker = await this.ctx.workerClient()
    const client = worker ?? (workerOnly ? null : this.ctx.client())
    if (!client) return null
    if (job.canceled || this.ctx.stopped()) {
      this.finishCanceled(job, attachmentId)
      return null
    }
    job.announced = true
    this.ctx.emitState({
      attachmentId,
      messageId,
      status: source === "prefetch" ? "prefetching" : "downloading",
      source
    })
    if (DEBUG) {
      logger.info("[attach] begin", {
        messageId,
        attachmentId,
        uid,
        part: attachment.part,
        size: attachment.size,
        filename: attachment.filename,
        chunkSize
      })
    }
    const lock = await client.getMailboxLock(folder.path)
    try {
      let part = attachment.part
      let fallbackName: string | null = null
      let fallbackMime: string | null = null
      if (!part) {
        // 老数据没记 part：退回取一次 BODYSTRUCTURE（按文件名匹配，取不到就第一个）
        const found = await client.fetchOne(String(uid), { bodyStructure: true }, { uid: true })
        if (!found || !found.bodyStructure) return null
        const parts = collectAttachmentParts(found.bodyStructure)
        const match = parts.find((item) => item.filename === attachment.filename) ?? parts[0]
        if (!match) return null
        part = match.part
        fallbackName = match.filename
        fallbackMime = match.mime
      }
      const download = await client.download(String(uid), part, {
        uid: true,
        chunkSize
      })
      if (!download?.content) return null
      if (DEBUG) {
        logger.info("[attach] stream open", {
          uid,
          part,
          size: attachment.size,
          meta: download.meta
            ? { filename: download.meta.filename, expectedSize: download.meta.expectedSize }
            : null
        })
      }
      const total = attachment.size ?? download.meta?.expectedSize ?? null
      const report = (loaded: number) => {
        for (const listener of listeners) listener(loaded, total)
      }
      // 自己拿一层 PassThrough：个别 Exchange/网关在「最后一段数据」发完后不结束 FETCH 响应，
      // imapflow 会一直等。若已收到的字节数达到附件大小且 5s 没有新字节，就主动收尾。
      const output = new PassThrough()
      download.content.pipe(output)
      // pipe 不转发 error：源流出错时必须让 pipeline 也能 reject，否则 watchdog 之前会一直挂着
      download.content.once("error", (error) => output.destroy(error))
      let finalized = false
      let lastReport = 0
      let lastBytes = 0
      let lastBytesAt = Date.now()
      const streamStartedAt = lastBytesAt
      job.abort = () => {
        download.content?.unpipe(output)
        download.content?.destroy(new Error("canceled"))
        output.destroy(new Error("canceled"))
      }
      if (job.canceled) job.abort()
      const watchdog = setInterval(() => {
        const idle = Date.now() - lastBytesAt
        // 数据已齐、只是协议流没结束：别把完整文件当成 stalled 重下；是否安全收尾见 attachment-tail.ts
        if (!finalized && shouldFinalizeCompletePayload(lastBytes, total, idle)) {
          finalized = true
          logger.warn("[sync] attachment stream did not end, finalizing complete payload", {
            attachmentId,
            lastBytes,
            total
          })
          download.content?.unpipe(output)
          download.content?.destroy()
          output.end()
          return
        }
        if (!finalized && idle > ATTACHMENT_STALL_MS) {
          download.content?.destroy(new Error("stalled"))
          output.destroy(new Error("stalled"))
        }
      }, 2_000)
      try {
        const loaded = await streamToFile(output, target, (bytes) => {
          lastBytes = bytes
          lastBytesAt = Date.now()
          // 进度最多 8 次/秒：IPC 太密没必要，chip 上的百分比够用
          const now = Date.now()
          if (now - lastReport > 120) {
            lastReport = now
            report(bytes)
          }
        })
        if (job.canceled) {
          await rm(target, { force: true }).catch(() => undefined)
          return null
        }
        report(loaded)
      } catch (error) {
        if (job.canceled) {
          logger.error("[sync] attachment download canceled", attachmentId, lastBytes)
          this.finishCanceled(job, attachmentId)
          return null
        }
        // stalled / socket 错误交给 run() 重试；不要当成用户取消静默吞掉
        logger.warn("[sync] attachment attempt failed", attachmentId, lastBytes, String(error), {
          chunkSize,
          elapsedMs: Date.now() - streamStartedAt,
          bytesPerSecond: Math.round(lastBytes / Math.max(1, (Date.now() - streamStartedAt) / 1000))
        })
        throw error
      } finally {
        clearInterval(watchdog)
        // 正常结束时也要解绑：source 已经 end，destroy 不会影响已完成的 output
        download.content?.unpipe(output)
        job.abort = null
      }
      // 下载期间邮件可能已被清空/删除：落盘完成后再核一次，避免把缓存目录重新建回来
      if (job.canceled || !this.ctx.messageExists(messageId)) {
        await rm(target, { force: true }).catch(() => undefined)
        if (job.canceled) this.finishCanceled(job, attachmentId)
        return null
      }
      job.announced = false
      setAttachmentCached(attachmentId, Date.now())
      this.ctx.emitState({ attachmentId, messageId, status: "cached", source, path: target })
      // 下载完成后的 LRU 清理防抖合并；被清掉的附件广播 removed，让阅读器 chip / 附件页同步回落
      pruneAttachmentCacheSoon((removed) => {
        clearAttachmentCached(removed.map((item) => item.attachmentId))
        for (const item of removed) {
          this.ctx.emitState({
            attachmentId: item.attachmentId,
            messageId: item.messageId,
            status: "removed",
            source: "prefetch"
          })
        }
      })
      return {
        filename: attachment.filename ?? download.meta?.filename ?? fallbackName ?? "附件",
        mime: attachment.mime ?? download.meta?.contentType ?? fallbackMime,
        path: target
      }
    } finally {
      job.abort = null
      lock.release()
    }
  }
}
