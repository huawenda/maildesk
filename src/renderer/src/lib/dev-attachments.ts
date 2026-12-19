import { useSyncExternalStore } from "react"
import type { AttachmentListItem, AttachmentListQuery } from "@shared/types"

const STORAGE_KEY = "maildesk.devAttachmentsPreview"

export const DEV_ATTACHMENTS_DEFAULT = 237
export const DEV_ATTACHMENTS_MIN = 1
export const DEV_ATTACHMENTS_MAX = 5000

/**
 * 开发模式下的附件分页模拟（只影响渲染层列表与翻页，不请求主进程、不改数据库）。
 * 生产构建里恒返回 null，不读 localStorage。
 */
export interface DevAttachmentsOverride {
  /** 筛选前的模拟附件总数；按真实分页逻辑切片 */
  total: number
}

export function clampDevAttachmentsTotal(value: unknown): number {
  const number =
    typeof value === "number" && Number.isFinite(value) ? Math.round(value) : DEV_ATTACHMENTS_DEFAULT
  return Math.max(DEV_ATTACHMENTS_MIN, Math.min(DEV_ATTACHMENTS_MAX, number))
}

export function defaultDevAttachmentsOverride(): DevAttachmentsOverride {
  return { total: DEV_ATTACHMENTS_DEFAULT }
}

const MOCK_FILES = [
  { label: "合同扫描件", ext: "pdf", mime: "application/pdf" },
  { label: "报价单", ext: "pdf", mime: "application/pdf" },
  { label: "数据表", ext: "xlsx", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
  { label: "设计稿", ext: "png", mime: "image/png" },
  { label: "项目资料", ext: "docx", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
  { label: "归档文件", ext: "zip", mime: "application/zip" },
  { label: "会议纪要", ext: "txt", mime: "text/plain" }
] as const

const MOCK_SENDERS = [
  { name: "张三", addr: "zhangsan@example.com" },
  { name: "李四", addr: "lisi@example.com" },
  { name: "王五", addr: "wangwu@example.com" },
  { name: "赵六", addr: "zhaoliu@example.com" },
  { name: "陈七", addr: "chenqi@example.com" }
] as const

const MOCK_SUBJECTS = [
  "季度对账材料",
  "项目验收资料",
  "设计评审反馈",
  "采购清单更新",
  "会议纪要与后续安排"
] as const

/** 固定基准时间：2026-12-19 10:00 +08:00 */
const BASE_TIME = Date.UTC(2026, 11, 19, 2, 0, 0)

/** 生成确定性的模拟附件（同一 total 每次结果一致，翻页之间 id / 顺序保持稳定）。 */
export function buildDevAttachments(total: number): AttachmentListItem[] {
  const count = clampDevAttachmentsTotal(total)
  const items: AttachmentListItem[] = []
  for (let index = 0; index < count; index += 1) {
    const file = MOCK_FILES[index % MOCK_FILES.length]
    const messageIndex = Math.floor(index / 3)
    const sender = MOCK_SENDERS[messageIndex % MOCK_SENDERS.length]
    const subject = MOCK_SUBJECTS[messageIndex % MOCK_SUBJECTS.length]
    const fileNumber = index + 1
    items.push({
      id: `dev-attachment-${fileNumber}`,
      messageId: `dev-message-${messageIndex + 1}`,
      filename: `${file.label}-${String(fileNumber).padStart(3, "0")}.${file.ext}`,
      mime: file.mime,
      size: (((index * 7919 + 173) % 8600) + 40) * 1024,
      subject: `模拟邮件 #${messageIndex + 1} · ${subject}`,
      fromName: sender.name,
      fromAddr: sender.addr,
      sentAt: BASE_TIME - index * 37 * 60 * 1000,
      folderId: "dev-inbox",
      folderName: "收件箱",
      folderRole: "inbox",
      folderLocal: false,
      accountId: "dev-account",
      accountEmail: "dev@simulation.local",
      cachedAt: null,
      localPath: null,
      removable: true,
      prefetchState: null
    })
  }
  return items
}

/** 模拟 `attachments:list`：筛选 / 排序 / 分页语义与主进程一致，覆盖分页边界与筛选联动。 */
export function listDevAttachments(
  override: DevAttachmentsOverride,
  query: AttachmentListQuery
): { items: AttachmentListItem[]; total: number } {
  const base = buildDevAttachments(override.total)
  const keyword = (query.q ?? "").trim().toLowerCase()
  const filtered = base.filter((item) => {
    // 模拟数据全部是未下载；已下载 / 下载中筛选没有匹配项
    if (query.status === "downloaded" || query.status === "downloading") return false
    // 模拟数据不属于任何真实文件夹
    if (query.folderId) return false
    if (!keyword) return true
    return (
      (item.filename ?? "").toLowerCase().includes(keyword) ||
      (item.subject ?? "").toLowerCase().includes(keyword) ||
      (item.fromName ?? "").toLowerCase().includes(keyword) ||
      (item.fromAddr ?? "").toLowerCase().includes(keyword)
    )
  })
  const sort = query.sort ?? "time"
  const direction = query.direction === "asc" ? 1 : -1
  const sorted = [...filtered].sort((a, b) => {
    let diff = 0
    if (sort === "name") diff = (a.filename ?? "").localeCompare(b.filename ?? "", "zh-CN")
    else if (sort === "size") diff = (a.size ?? 0) - (b.size ?? 0)
    else diff = (a.sentAt ?? 0) - (b.sentAt ?? 0)
    if (diff === 0) diff = a.id.localeCompare(b.id)
    return diff * direction
  })
  const offset = Math.max(0, query.offset)
  const limit = Math.max(0, query.limit)
  return { items: sorted.slice(offset, offset + limit), total: sorted.length }
}

const listeners = new Set<() => void>()
let snapshot: DevAttachmentsOverride | null = null
let loaded = false

function readStored(): DevAttachmentsOverride | null {
  if (!import.meta.env.DEV) return null
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<DevAttachmentsOverride>
    if (!parsed || typeof parsed !== "object") return null
    return { total: clampDevAttachmentsTotal(parsed.total) }
  } catch {
    return null
  }
}

function ensureLoaded(): void {
  if (loaded || !import.meta.env.DEV) return
  loaded = true
  snapshot = readStored()
}

function emit(): void {
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  ensureLoaded()
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function getSnapshot(): DevAttachmentsOverride | null {
  ensureLoaded()
  return snapshot
}

function getServerSnapshot(): null {
  return null
}

export function getDevAttachmentsOverride(): DevAttachmentsOverride | null {
  ensureLoaded()
  return snapshot
}

export function setDevAttachmentsOverride(next: DevAttachmentsOverride | null): void {
  if (!import.meta.env.DEV) return
  loaded = true
  snapshot = next ? { total: clampDevAttachmentsTotal(next.total) } : null
  try {
    if (snapshot) window.localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot))
    else window.localStorage.removeItem(STORAGE_KEY)
  } catch {
    /* 隐私模式写不了，不影响当前会话预览 */
  }
  emit()
}

export function useDevAttachmentsOverride(): DevAttachmentsOverride | null {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
}
