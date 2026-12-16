/**
 * 附件的「导出侧」业务：保存 / 预览 / 打开 / 批量保存。
 *
 * 这一层只负责「文件怎么落地、怎么交给系统」，IPC 入口只做参数校验与转发，
 * 避免 `ipc/index.ts` 继续堆文件对话框和路径处理。
 */
import { app, BrowserWindow, clipboard, dialog, shell } from "electron"
import { access, copyFile, mkdir, readFile, stat } from "node:fs/promises"
import { join } from "node:path"
import type { Attachment, AttachmentSaveResult, AttachmentPreviewResult } from "@shared/types"
import { getAttachment, getMessage, getMessageLocator, isMessageArchived, setAttachmentPath } from "./db/messages"
import { getFolder } from "./db/folders"
import { clearAttachmentLocalState } from "./db/attachments"
import { attachmentCachePath, cachedFile, removeAttachmentCache } from "./attachments"
import {
  broadcastAttachmentState,
  cancelAttachmentDownload,
  downloadAttachment,
  recordDownloadPath,
  suppressPrefetchForAttachment
} from "./sync/manager"

/** 批量保存时单张图片预览要读进内存，上限与渲染层提示保持一致。 */
const PREVIEW_MAX_BYTES = 8 * 1024 * 1024

/** 文件名里不能出现 Windows 保留字符；空名退回「附件」。 */
function safeFilename(name: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").trim()
  return cleaned.length > 0 ? cleaned.slice(0, 180) : "附件"
}

/** 同目录重名时追加 (1)(2)…，不覆盖用户已有文件。 */
async function uniquePath(dir: string, name: string): Promise<string> {
  const dot = name.lastIndexOf(".")
  const stem = dot > 0 ? name.slice(0, dot) : name
  const ext = dot > 0 ? name.slice(dot) : ""
  let candidate = join(dir, name)
  let index = 1
  while (await exists(candidate)) {
    candidate = join(dir, `${stem} (${index})${ext}`)
    index += 1
  }
  return candidate
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

/**
 * 打开 / 预览 / 另存时优先用用户另存路径（local_path），其次缓存。
 * 只认缓存会在「缓存被清、只剩另存文件」时重新从服务器拉一遍（慢速邮箱代价很大）。
 */
export async function existingLocalFile(
  messageId: string,
  attachmentId: string,
  meta: Attachment
): Promise<{ path: string; mime: string | null; filename: string } | null> {
  const filename = meta.filename ?? "附件"
  if (meta.localPath && (await exists(meta.localPath))) {
    return { path: meta.localPath, mime: meta.mime, filename }
  }
  const cache = attachmentCachePath(messageId, attachmentId, filename)
  if (await cachedFile(cache)) return { path: cache, mime: meta.mime, filename }
  return null
}

export async function saveAttachmentTo(
  win: BrowserWindow | null,
  messageId: string,
  attachmentId: string
): Promise<AttachmentSaveResult> {
  const meta = getAttachment(attachmentId)
  if (!meta) return { saved: false, error: "not-found: attachment" }
  const filename = safeFilename(meta.filename ?? "附件")
  const options = { title: "保存附件", defaultPath: join(app.getPath("downloads"), filename) }
  const picked = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
  if (picked.canceled || !picked.filePath) return { saved: false }
  const file = (await existingLocalFile(messageId, attachmentId, meta)) ?? (await downloadAttachment(messageId, attachmentId))
  if (!file) return { saved: false, error: "network: 拉取附件失败，请先同步这封邮件" }
  // 缓存命中时这里只是一次本地拷贝，大附件也是秒落盘
  if (file.path !== picked.filePath) await copyFile(file.path, picked.filePath)
  setAttachmentPath(attachmentId, picked.filePath)
  recordDownloadPath(attachmentId, picked.filePath)
  return { saved: true, path: picked.filePath }
}

export async function previewAttachment(
  messageId: string,
  attachmentId: string
): Promise<AttachmentPreviewResult> {
  const meta = getAttachment(attachmentId)
  if (!meta) return { ok: false, error: "not-found: attachment" }
  const mime = meta.mime ?? ""
  if (!mime.startsWith("image/")) return { ok: false, error: "unsupported: 只有图片可以预览" }
  if ((meta.size ?? 0) > PREVIEW_MAX_BYTES) return { ok: false, error: "unsupported: 图片超过 8MB" }
  const file = (await existingLocalFile(messageId, attachmentId, meta)) ?? (await downloadAttachment(messageId, attachmentId))
  if (!file) return { ok: false, error: "network: 拉取附件失败" }
  // 大小未知时不能直接 readFile：40MB 的附件会整块进内存再被拒
  try {
    const info = await stat(file.path)
    if (info.size > PREVIEW_MAX_BYTES) return { ok: false, error: "unsupported: 图片超过 8MB" }
  } catch {
    return { ok: false, error: "network: 拉取附件失败" }
  }
  const buffer = await readFile(file.path)
  if (buffer.length > PREVIEW_MAX_BYTES) return { ok: false, error: "unsupported: 图片超过 8MB" }
  return {
    ok: true,
    dataUrl: "data:" + (file.mime ?? mime) + ";base64," + buffer.toString("base64"),
    mime: file.mime ?? mime,
    name: file.filename
  }
}

/** 打开附件：缓存文件就是最终文件，直接交给系统默认程序（不再复制到 temp）。 */
export async function openAttachment(
  messageId: string,
  attachmentId: string
): Promise<{ ok: boolean; path?: string; error?: string }> {
  const meta = getAttachment(attachmentId)
  if (!meta) return { ok: false, error: "not-found: attachment" }
  const file = (await existingLocalFile(messageId, attachmentId, meta)) ?? (await downloadAttachment(messageId, attachmentId))
  if (!file) return { ok: false, error: "network: 拉取附件失败，请先同步这封邮件" }
  const failure = await shell.openPath(file.path)
  if (!failure) recordDownloadPath(attachmentId, file.path)
  return failure ? { ok: false, error: failure } : { ok: true, path: file.path }
}

/** 附件管理页：定位本地文件（优先用户保存路径，其次缓存），不依赖下载管理器。 */
export async function locateAttachment(
  messageId: string,
  attachmentId: string,
  action: "reveal" | "copy"
): Promise<{ ok: boolean; path?: string }> {
  const meta = getAttachment(attachmentId)
  if (!meta) return { ok: false }
  const candidates: string[] = []
  if (meta.localPath) candidates.push(meta.localPath)
  candidates.push(attachmentCachePath(messageId, attachmentId, meta.filename ?? "附件"))
  for (const path of candidates) {
    if (!(await exists(path))) continue
    if (action === "reveal") shell.showItemInFolder(path)
    else clipboard.writeText(path)
    return { ok: true, path }
  }
  return { ok: false }
}

/** 附件的本地副本是否由服务器侧可重新下载（不是本地账户 / 已归档的唯一副本）。 */
export function isAttachmentRemovable(messageId: string): boolean {
  try {
    const locator = getMessageLocator(messageId)
    return !getFolder(locator.folderId)?.local && !isMessageArchived(messageId)
  } catch {
    return false
  }
}

/** 本地已有附件文件（另存路径优先，其次缓存）；没有返回 null。批量任务用来判断跳过/已保存。 */
export async function localAttachmentFile(
  messageId: string,
  attachmentId: string
): Promise<{ path: string; mime: string | null; filename: string } | null> {
  const meta = getAttachment(attachmentId)
  if (!meta) return null
  try {
    getMessageLocator(messageId)
  } catch {
    return null
  }
  return existingLocalFile(messageId, attachmentId, meta)
}

/** 批量保存：弹一次目录选择框（取消返回 null）。 */
export async function chooseBatchSaveDirectory(win: BrowserWindow | null): Promise<string | null> {
  const options = {
    title: "选择保存附件的文件夹",
    properties: ["openDirectory" as const, "createDirectory" as const]
  }
  const picked = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
  if (picked.canceled || picked.filePaths.length === 0) return null
  return picked.filePaths[0]
}

/** 批量保存的单项：本地没有就按需下载到缓存，再复制到用户选的目录并记录 local_path。 */
export async function copyAttachmentIntoDirectory(
  messageId: string,
  attachmentId: string,
  dir: string,
  isCanceled?: () => boolean
): Promise<{ ok: boolean; path?: string; skipped?: boolean }> {
  const meta = getAttachment(attachmentId)
  if (!meta) return { ok: false }
  try {
    getMessageLocator(messageId)
  } catch {
    return { ok: false }
  }
  const local = await existingLocalFile(messageId, attachmentId, meta)
  if (isCanceled?.()) return { ok: false }
  // 本地账户 / 归档邮件的唯一副本丢了就没有来源可下载：记为跳过，不算网络失败
  if (!local && !isAttachmentRemovable(messageId)) return { ok: false, skipped: true }
  const file = local ?? (await downloadAttachment(messageId, attachmentId))
  if (!file || isCanceled?.()) return { ok: false }
  const target = await uniquePath(dir, safeFilename(meta.filename ?? "附件"))
  await copyFile(file.path, target)
  setAttachmentPath(attachmentId, target)
  recordDownloadPath(attachmentId, target)
  return { ok: true, path: target }
}

/** 附件管理页：删除本地副本（缓存目录），并把状态清回「未下载」；用户另存的文件保留。 */
export async function deleteAttachment(
  messageId: string,
  attachmentId: string
): Promise<{ ok: boolean; error?: string }> {
  const meta = getAttachment(attachmentId)
  if (!meta) return { ok: false, error: "not-found: attachment" }
  // 本地账户与已归档邮件的附件只剩本地这一份（服务器副本已删），删掉就真的没了
  try {
    const locator = getMessageLocator(messageId)
    if (getFolder(locator.folderId)?.local || isMessageArchived(messageId)) {
      return { ok: false, error: "unsupported: 本地或归档邮件的附件是唯一副本，不能删除" }
    }
  } catch {
    return { ok: false, error: "not-found: message" }
  }
  // 正在下载（手动或自动预取）的先停掉，避免删完又被写回
  cancelAttachmentDownload(attachmentId, { allowPrefetch: true })
  const removed = await removeAttachmentCache(messageId, attachmentId)
  if (!removed) {
    // 文件被占用 / 权限问题时不能清库标记：否则界面说删了、磁盘还在，下次打开又变回已下载
    return { ok: false, error: "busy: 本地文件正在被占用，无法删除本地副本" }
  }
  // 持久化预取队列里仍排队的条目不能再把这个附件下回来
  suppressPrefetchForAttachment(messageId, attachmentId)
  clearAttachmentLocalState(attachmentId)
  // 阅读器 chip / 其他窗口同步回落成「未下载」
  broadcastAttachmentState({ attachmentId, messageId, status: "removed", source: "manual" })
  return { ok: true }
}

export async function saveAllAttachments(
  win: BrowserWindow | null,
  messageId: string
): Promise<{ saved: number; failed: number; savedIds: string[]; failedIds: string[]; dir?: string }> {
  const detail = getMessage(messageId)
  if (detail.attachments.length === 0) return { saved: 0, failed: 0, savedIds: [], failedIds: [] }
  const options = {
    title: "选择保存附件的文件夹",
    properties: ["openDirectory" as const, "createDirectory" as const]
  }
  const picked = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
  if (picked.canceled || picked.filePaths.length === 0) {
    return { saved: 0, failed: 0, savedIds: [], failedIds: [] }
  }
  const dir = picked.filePaths[0]
  await mkdir(dir, { recursive: true })
  const savedIds: string[] = []
  const failedIds: string[] = []
  for (const item of detail.attachments) {
    try {
      const meta = getAttachment(item.id)
      const local = meta ? await existingLocalFile(messageId, item.id, meta) : null
      const file = local ?? (await downloadAttachment(messageId, item.id))
      if (!file) {
        failedIds.push(item.id)
        continue
      }
      const target = await uniquePath(dir, safeFilename(item.filename ?? "附件"))
      await copyFile(file.path, target)
      setAttachmentPath(item.id, target)
      recordDownloadPath(item.id, target)
      savedIds.push(item.id)
    } catch {
      failedIds.push(item.id)
    }
  }
  return { saved: savedIds.length, failed: failedIds.length, savedIds, failedIds, dir }
}
