/**
 * 附件在 UI 上的统一展示状态（2026-12-01）。
 *
 * 三处入口（正文 chips / 标题栏下载浮层 / 附件管理页）共享同一套优先级：
 * 进行中 > 正在保存 > 已保存 > 已缓存 > 失败 > 未下载。
 *
 * 关键点：
 * - 进行中来自主进程 `attachments:state` / `attachments:downloads`；
 * - `saved` / `cached` 是持久状态（localPath / cachedAt），不会因为一次失败被抹掉；
 * - canceled 与 idle 等价，有缓存时仍显示已缓存。
 */
export type AttachmentTransferStatus =
  | "queued"
  | "prefetching"
  | "downloading"
  | "cached"
  | "error"
  | "canceled"
  | "removed"

export type AttachmentDisplayStatus =
  | "idle"
  | "queued"
  | "prefetching"
  | "downloading"
  | "saving"
  | "saved"
  | "cached"
  | "error"

/** 附件管理页行状态：显示状态 + 持久队列 / 唯一副本丢失等降级信息。 */
export type AttachmentRowStatus =
  | "downloaded"
  | "queued"
  | "prefetching"
  | "downloading"
  | "error"
  | "missing"
  | "retrying"
  | "skipped"
  | "lost"

export function attachmentDisplayStatus(input: {
  /** 主进程最近一次 transfer 状态 */
  transferStatus?: AttachmentTransferStatus
  /** 本次会话的保存动作是否进行中 / 已成功 */
  saving?: boolean
  saved?: boolean
  /** 有缓存文件（cachedAt） */
  cached?: boolean
}): AttachmentDisplayStatus {
  const transfer = input.transferStatus
  // 本地副本被删除 / LRU 清掉后，旧 cachedAt/localPath 不再代表「已下载」
  if (transfer === "removed") return "idle"
  if (transfer === "queued") return "queued"
  if (transfer === "prefetching" || transfer === "downloading") return transfer
  if (input.saving) return "saving"
  if (input.saved) return "saved"
  if (input.cached || transfer === "cached") return "cached"
  if (transfer === "error") return "error"
  return "idle"
}

export function attachmentRowStatus(
  item: {
    cachedAt: number | null
    localPath: string | null
    removable: boolean
    prefetchState?: "retrying" | "skipped" | null
  },
  transferStatus?: AttachmentTransferStatus
): AttachmentRowStatus {
  const display = attachmentDisplayStatus({
    transferStatus,
    cached: item.cachedAt !== null || Boolean(item.localPath)
  })
  if (display === "queued" || display === "prefetching" || display === "downloading" || display === "error") {
    return display
  }
  if (display === "cached" || display === "saving" || display === "saved") return "downloaded"
  // 本地账户 / 归档邮件的附件只剩本地一份：缓存丢了就无法再从服务器补下
  if (!item.removable) return "lost"
  if (item.prefetchState === "retrying") return "retrying"
  if (item.prefetchState === "skipped") return "skipped"
  return "missing"
}
