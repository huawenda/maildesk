/** 附件管理页固定列布局常量（表头与行共用；可拖动列分隔线调整，宽度持久化在 localStorage）。 */
export const ROW_HEIGHT = 32
export const ROW_LAYOUT = "flex items-center px-4"

/** 文件名占剩余宽度，其余列可拖动列分隔线调整（持久化到 localStorage，键与邮件列表分开） */
export interface AttachmentCols {
  size: number
  status: number
  actions: number
  message: number
  sender: number
  folder: number
  time: number
}

export const COLS_KEY = "maildesk.attachmentCols"
export const NAME_MIN = 180
/** 行左右内边距 px-4（32）：算可分配宽度时先扣掉 */
export const ROW_CHROME = 32
export const DEFAULT_COLS: AttachmentCols = {
  size: 80,
  status: 130,
  actions: 86,
  message: 200,
  sender: 130,
  folder: 110,
  time: 130
}
export const COL_MIN: AttachmentCols = {
  size: 56,
  status: 64,
  actions: 86,
  message: 120,
  sender: 90,
  folder: 80,
  time: 110
}
/** 可调列从左到右的顺序：拖动某列左边缘时，宽度在它与左邻列之间转移 */
export const COL_ORDER: (keyof AttachmentCols)[] = ["size", "status", "actions", "message", "sender", "folder", "time"]

export const sumCols = (cols: AttachmentCols) => COL_ORDER.reduce((total, key) => total + cols[key], 0)

export function clampCol(key: keyof AttachmentCols, value: unknown): number {
  const number = typeof value === "number" && Number.isFinite(value) ? value : DEFAULT_COLS[key]
  return Math.max(COL_MIN[key], Math.round(number))
}

/** 补齐缺失的列（例如 HMR 后旧 state 里还没有新增的列），避免宽度变成 auto、表头与行错位 */
export function normalizeCols(input: Partial<AttachmentCols> | null | undefined): AttachmentCols {
  return {
    size: clampCol("size", input?.size),
    status: clampCol("status", input?.status),
    actions: clampCol("actions", input?.actions),
    message: clampCol("message", input?.message),
    sender: clampCol("sender", input?.sender),
    folder: clampCol("folder", input?.folder),
    time: clampCol("time", input?.time)
  }
}
