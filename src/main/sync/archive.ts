import type { ImapFlow } from "imapflow"
import type { ArchiveResult, ArchiveRule, Folder } from "@shared/types"
import { getFolder } from "../db/folders"
import { archiveCandidates, archiveIntoLocalFolder, getMessageAttachments } from "../db/messages"
import { logger } from "../log"

/**
 * 本地归档（自动存档）执行器。
 *
 * 语义：先把正文与全部附件落到本地（附件走已有缓存管线），确认本地齐全后才删除
 * 服务器副本，最后写 `archived_at`。任何一步失败都跳过这封，服务器副本保持不动。
 * 不导出 `.eml`，不搬服务器目录——目标就是「省服务器配额，内容本机可读」。
 */
export interface ArchiveContext {
  accountId: string
  accountEmail: string
  client(): ImapFlow | null
  ensureConnected(): Promise<void>
  stopped(): boolean
  /** 正文缺失时补一次（调用方已经持有同步队列，不能再排一次队） */
  ensureBody(messageId: string): Promise<boolean>
  /** 用户请求在安全点停止（当前一封处理完就停）；与引擎整体停止不同 */
  shouldStop?(): boolean
  /** 确保附件已在本地缓存；失败返回 false */
  cacheAttachment(messageId: string, attachmentId: string): Promise<boolean>
  /** 删除服务器副本；服务器上已不存在视为成功 */
  deleteServerCopy(folder: Folder, uid: number): Promise<void>
  /** 归档成功（本地行已搬走）：清掉该源 UID 的待推送状态 */
  onArchived?(messageId: string, folderId: string, uid: number): void
}

export interface ArchiveRunOptions {
  /** 单轮处理上限：候选按最旧优先，剩余的下轮继续 */
  limit: number
  /** 归档后的本地目标文件夹（默认 MailDesk / 收件箱） */
  targetFolderId: string
  /** 进度回调：每封开始前与整轮结束时各一次（不带 UI 依赖，主进程自己广播） */
  onProgress?: (progress: {
    done: number
    total: number
    archived: number
    skipped: number
    failed: number
    subject?: string
  }) => void
}

export interface ArchiveRunOutcome extends ArchiveResult {
  /** 删除失败且本地已缓存：不影响已归档的，但要让日志能查 */
  errors: string[]
  /** 用户在安全点停止了本轮 */
  halted: boolean
}

const ARCHIVE_MISSING = /not found|no such|nonexistent|does not exist|unknown message/i

export async function runArchive(
  ctx: ArchiveContext,
  rule: ArchiveRule,
  options: ArchiveRunOptions
): Promise<ArchiveRunOutcome> {
  const startedAt = Date.now()
  const limit = Math.max(1, Math.min(options.limit, 500))
  const candidates = archiveCandidates(ctx.accountId, rule.months, rule.scope, limit)
  let archived = 0
  let skipped = 0
  let failed = 0
  let halted = false
  const errors: string[] = []

  if (candidates.length === 0) {
    return { at: startedAt, archived, skipped, failed, halted, errors }
  }

  await ctx.ensureConnected()
  if (!ctx.client()) throw new Error("未连接")

  let processed = 0
  const report = (subject?: string): void => {
    options.onProgress?.({
      done: processed,
      total: candidates.length,
      archived,
      skipped,
      failed,
      ...(subject ? { subject } : {})
    })
  }

  for (const candidate of candidates) {
    if (ctx.stopped()) break
    if (ctx.shouldStop?.()) {
      halted = true
      break
    }
    report(candidate.subject ?? undefined)
    const folder = getFolder(candidate.folderId)
    if (!folder) {
      skipped += 1
      processed += 1
      continue
    }

    try {
      // 1) 正文必须在本地：归档后服务器副本就没了，正文不能再懒加载
      if (!(await ctx.ensureBody(candidate.id))) {
        skipped += 1
        logger.warn("[archive] body unavailable, skip", ctx.accountEmail, folder.path, candidate.uid)
        continue
      }

      // 2) 附件逐个缓存；任一失败就整封跳过，绝不让「本地缺附件」的邮件删服务器副本。
      // 不能只信 attachment.cachedAt：文件可能被外部删除或上次清理失败，统一经下载器校验文件并补下
      let blocked = false
      for (const attachment of getMessageAttachments(candidate.id)) {
        const ok = await ctx.cacheAttachment(candidate.id, attachment.id)
        if (!ok) {
          blocked = true
          break
        }
      }
      if (blocked) {
        skipped += 1
        logger.warn("[archive] attachment unavailable, skip", ctx.accountEmail, folder.path, candidate.uid)
        continue
      }

      // 3) 本地齐全后才删服务器副本
      try {
        await ctx.deleteServerCopy(folder, candidate.uid)
      } catch (error) {
        const message = String(error)
        if (!ARCHIVE_MISSING.test(message)) throw error
        // 服务器上已经没有了（手机端删了/别处归档了）：本地缓存是完整的，直接标记归档
      }

      archiveIntoLocalFolder(candidate.id, options.targetFolderId, Date.now())
      ctx.onArchived?.(candidate.id, folder.id, candidate.uid)
      archived += 1
    } catch (error) {
      failed += 1
      const text = `${folder.path}#${candidate.uid}: ${String(error)}`
      if (errors.length < 20) errors.push(text)
      logger.error("[archive] failed", ctx.accountEmail, text)
    } finally {
      processed += 1
    }
  }

  // 结束态也推一次：UI 用它把进度条补满并显示最终计数
  report()

  if (archived > 0 || failed > 0 || skipped > 0) {
    logger.info(
      "[archive] run",
      ctx.accountEmail,
      "candidates", candidates.length,
      "archived", archived,
      "skipped", skipped,
      "failed", failed,
      "elapsedMs", Date.now() - startedAt
    )
  }

  return { at: startedAt, archived, skipped, failed, halted, errors }
}
