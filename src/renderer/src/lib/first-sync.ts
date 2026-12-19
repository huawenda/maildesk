import type { FirstSyncPhase } from "@shared/types"

/** 首次同步阶段的统一文案（状态页、列表卡片、事件时间线共用）。 */
export const FIRST_SYNC_PHASE_LABEL: Record<FirstSyncPhase, string> = {
  connecting: "正在连接",
  discovering: "正在发现文件夹",
  inbox: "正在下载收件箱",
  folders: "正在下载其他文件夹",
  backfill: "补全历史",
  ready: "已完成",
  error: "失败"
}

const PHASE_PERCENT: Record<FirstSyncPhase, number> = {
  connecting: 3,
  discovering: 8,
  inbox: 15,
  folders: 15,
  backfill: 88,
  ready: 100,
  error: 15
}

export interface FirstSyncView {
  phase: FirstSyncPhase
  foldersTotal: number
  foldersDone: number
  messagesFetched: number
  backfillDone?: number
  backfillTotal?: number
  paused?: boolean
  error?: string | null
}

/** 首次同步整体进度：文件夹阶段按 done/total 推进到 ~85%，补全历史按真实回溯进度推进到 99%。 */
export function firstSyncPercent(view: Pick<FirstSyncView, "phase" | "foldersDone" | "foldersTotal" | "backfillDone" | "backfillTotal">): number {
  if (view.phase === "folders" && view.foldersTotal > 0) {
    return Math.min(95, 15 + (view.foldersDone / view.foldersTotal) * 70)
  }
  if (view.phase === "backfill" && view.backfillTotal && view.backfillTotal > 0) {
    return Math.min(99, 88 + ((view.backfillDone ?? 0) / view.backfillTotal) * 11)
  }
  return PHASE_PERCENT[view.phase]
}

const PHASE_ORDER: FirstSyncPhase[] = [
  "connecting",
  "discovering",
  "inbox",
  "folders",
  "backfill",
  "ready"
]

export type FirstSyncStepState = "done" | "active" | "pending" | "error"

export interface FirstSyncStep {
  id: "connect" | "discover" | "inbox" | "folders" | "backfill" | "done"
  label: string
  state: FirstSyncStepState
  /** 步骤名右侧的简短补充，例如「14 个」「13 / 13 个」 */
  detail?: string
}

const STEP_DEFS: { id: FirstSyncStep["id"]; label: string }[] = [
  { id: "connect", label: "连接服务器" },
  { id: "discover", label: "发现文件夹" },
  { id: "inbox", label: "同步收件箱" },
  { id: "folders", label: "同步其他文件夹" },
  { id: "backfill", label: "补全数据" },
  { id: "done", label: "完成" }
]

/** 六步阶段清单：已完成 / 当前（含错误态）/ 未开始；错误态保留在当前步骤上。 */
export function firstSyncSteps(view: FirstSyncView): FirstSyncStep[] {
  const activeIndex =
    view.phase === "error" ? 4 : Math.max(0, PHASE_ORDER.indexOf(view.phase))
  return STEP_DEFS.map((def, index) => {
    let state: FirstSyncStepState
    if (view.phase === "ready") state = "done"
    else if (index < activeIndex) state = "done"
    else if (index === activeIndex) state = view.error || view.phase === "error" ? "error" : "active"
    else state = "pending"
    let detail: string | undefined
    if (def.id === "discover" && state === "done" && view.foldersTotal > 0) {
      detail = `${view.foldersTotal} 个`
    }
    if (def.id === "folders" && (state === "done" || state === "active") && view.foldersTotal > 0) {
      detail = `${view.foldersDone} / ${view.foldersTotal} 个`
    }
    return { ...def, state, ...(detail ? { detail } : {}) }
  })
}

/** 当前处于第几步（1 起，完成 = 6）：step 样式展示用。 */
export function firstSyncStepNumber(view: FirstSyncView): number {
  const steps = firstSyncSteps(view)
  const active = steps.findIndex((step) => step.state === "active" || step.state === "error")
  if (active >= 0) return active + 1
  return view.phase === "ready" ? steps.length : 1
}
