/**
 * 附件管理页的多选模型（纯函数，便于单测）。
 * 交互与邮件列表一致：普通点击单选、Ctrl/⌘+点击增减、Shift+点击从活动行整段选中。
 */
export interface AttachmentSelectionResult {
  ids: string[]
  /** Shift 范围的起点；null 表示没有活动行 */
  anchor: string | null
}

export function selectOnly(id: string): AttachmentSelectionResult {
  return { ids: [id], anchor: id }
}

export function toggleSelection(current: string[], id: string): AttachmentSelectionResult {
  const has = current.includes(id)
  return {
    ids: has ? current.filter((item) => item !== id) : [...current, id],
    anchor: id
  }
}

export function selectRange(
  order: string[],
  anchor: string | null,
  target: string
): AttachmentSelectionResult {
  const from = anchor ? order.indexOf(anchor) : -1
  const to = order.indexOf(target)
  if (from === -1 || to === -1) return { ids: [target], anchor: target }
  const [start, end] = from <= to ? [from, to] : [to, from]
  return { ids: order.slice(start, end + 1), anchor: target }
}

export function selectAll(order: string[]): AttachmentSelectionResult {
  return { ids: [...order], anchor: order[0] ?? null }
}

/** 列表刷新后剔除已不在当前列表里的 id，保持选择集合与可见行一致。 */
export function pruneSelection(current: string[], loaded: Set<string>): string[] {
  const next = current.filter((id) => loaded.has(id))
  return next.length === current.length ? current : next
}
