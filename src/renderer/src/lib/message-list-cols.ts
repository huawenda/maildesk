/** 紧凑视图列宽与布局常量（MessageList 表头 / 行 / 列宽 hook 共用）。 */

/* 紧凑视图的列宽：状态 / 附件固定，发件人 / 日期 / 大小可拖动列分隔线调整（持久化到 localStorage） */
/** 状态列 26px = 行首留白 8px + 18px 槽位；圆点居中后落在列表左缘到回形针列之间的正中 */
export const COL_STATUS = "w-[26px]"
export const COL_ATTACH = "w-[28px]"

export interface CompactCols {
  sender: number
  date: number
  size: number
  /** 搜索结果里的「文件夹」列（只在搜索 + 紧凑时出现） */
  folder: number
}

export const COLS_KEY = "maildesk.compactCols"
export const DEFAULT_COLS: CompactCols = { sender: 140, date: 72, size: 52, folder: 92 }
// 日期最长是「11-21 23:20」，低于 72px 会折行；大小列同理（「568 KB」）
export const COL_MIN: CompactCols = { sender: 56, date: 72, size: 48, folder: 64 }
/** 状态列 + 附件列的固定占位，剩下的才分给可调列 */
export const COL_FIXED = 26 + 28
export const SUBJECT_MIN = 96

const DATE_FONT = '12.5px "Segoe UI Variable Text", "Segoe UI", "Microsoft YaHei UI", system-ui, sans-serif'
let dateCtx: CanvasRenderingContext2D | null | undefined
let weekdayDateMin: number | null = null

/** 日期列放得下「11-19 (周四) 13:28」时才加周几，否则退回短格式 */
export function fitsWeekdayDate(available: number): boolean {
  if (dateCtx === undefined) dateCtx = document.createElement("canvas").getContext("2d")
  if (!dateCtx) return available >= 128
  if (weekdayDateMin === null) {
    dateCtx.font = DATE_FONT
    weekdayDateMin =
      Math.max(
        dateCtx.measureText("11-19 (周四) 13:28").width,
        dateCtx.measureText("2025-04-30 (周三)").width
      ) + 2
  }
  return available >= weekdayDateMin
}

export function clampCol(key: keyof CompactCols, value: unknown): number {
  const number = typeof value === "number" && Number.isFinite(value) ? value : DEFAULT_COLS[key]
  return Math.max(COL_MIN[key], Math.round(number))
}

/** 补齐缺失列并钳制到最小宽度（HMR 后旧 state / 旧 localStorage 兼容）。 */
export function normalizeCompactCols(input: Partial<CompactCols> | null | undefined): CompactCols {
  return {
    sender: clampCol("sender", input?.sender),
    date: clampCol("date", input?.date),
    size: clampCol("size", input?.size),
    folder: clampCol("folder", input?.folder)
  }
}

export function readCompactCols(): CompactCols {
  try {
    const raw = window.localStorage.getItem(COLS_KEY)
    if (!raw) return DEFAULT_COLS
    return normalizeCompactCols(JSON.parse(raw) as Partial<CompactCols>)
  } catch {
    return DEFAULT_COLS
  }
}
