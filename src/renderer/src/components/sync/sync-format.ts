import type {
  AccountSyncSnapshot,
  FolderSyncSnapshot,
  SyncMode,
  SyncState
} from "@shared/types"
import { folderRoleLabel } from "@/lib/live"

/** IMAP 路径的最后一段（自建文件夹在侧栏也是按这一段显示）。 */
export const pathLeaf = (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() ?? path

/**
 * 文件夹展示名按「侧栏口径」：系统文件夹用中文角色名，自建文件夹只取路径最后一段。
 * 必须只看这个账户自己的文件夹——同步页可以查看非当前侧栏账户，不能借用侧栏映射。
 */
export const folderSnapshotLabel = (folder: Pick<FolderSyncSnapshot, "path" | "name" | "role">): string =>
  folderRoleLabel(folder.role) ?? (pathLeaf(folder.path) || folder.name)

export const SECURITY_LABEL: Record<string, string> = {
  tls: "TLS",
  starttls: "STARTTLS",
  "tls-insecure": "TLS（不校验证书）",
  "starttls-insecure": "STARTTLS（不校验证书）",
  none: "不加密"
}

export const STATE_LABEL: Record<SyncState, string> = {
  disconnected: "未连接",
  connecting: "正在连接",
  selecting: "正在打开文件夹",
  fetching: "正在下载邮件",
  idling: "已同步",
  error: "同步出错"
}

export const ACTIVE_STATES: SyncState[] = ["connecting", "selecting", "fetching"]

/** 最近一次扫描走的增量模式：确认 QRESYNC/CONDSTORE 是否真的生效就看这里。 */
export const MODE_LABEL: Record<SyncMode, string> = {
  qresync: "增量 QRESYNC",
  condstore: "增量 CONDSTORE",
  full: "全量扫描",
  reset: "UID 重建",
  noop: "无变化"
}

/** 文件夹表：`table-auto` 各列按内容自适应宽度，文件夹列（`w-full` + `max-w-0`）吃剩余空间并截断长名称。 */
export const MODE_SHORT: Record<SyncMode, string> = {
  qresync: "QRESYNC",
  condstore: "CONDSTORE",
  full: "全量",
  reset: "重建",
  noop: "无变化"
}

const PASS_KIND_LABEL: Record<string, string> = {
  bootstrap: "首屏",
  delta: "增量",
  reconcile: "对账",
  backfill: "回溯",
  archive: "归档",
  empty: "清空"
}

export const passKindLabel = (kind: string): string => PASS_KIND_LABEL[kind] ?? kind

export const passErrorLabel = (error: string): string => (error === "interrupted" ? "进程中断" : error)

export const timeAgo = (timestamp: number): string => {
  const minutes = Math.max(0, Math.round((Date.now() - timestamp) / 60_000))
  if (minutes < 1) return "刚刚"
  if (minutes < 60) return `${minutes} 分钟前`
  const hours = Math.round(minutes / 60)
  return hours < 24 ? `${hours} 小时前` : `${Math.round(hours / 24)} 天前`
}

export const clock = (timestamp: number): string =>
  new Date(timestamp).toLocaleTimeString("zh-CN", { hour12: false })

/** 绝对时刻（悬停提示用）：yyyy/m/d hh:mm:ss，和设置页的同步时间口径一致 */
export const fullTime = (timestamp: number): string => {
  const date = new Date(timestamp)
  const pad = (value: number) => String(value).padStart(2, "0")
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

/** 定时器剩余时间：超过一分钟显示 m:ss，否则显示 Ns。 */
export const countdown = (at?: number): string => {
  if (!at) return "—"
  const left = Math.max(0, at - Date.now())
  const seconds = Math.ceil(left / 1000)
  if (seconds < 60) return `${seconds}s`
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`
}

/** 状态胶囊 / 徽章共用的一行排版 */
export const CHIP = "inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-[2px] text-[11px] font-medium leading-4"

export const statePillClass = (state: SyncState): string => {
  if (state === "error") return "bg-destructive/10 text-destructive"
  if (state === "idling") return "bg-success/10 text-success"
  if (ACTIVE_STATES.includes(state)) return "bg-primary/10 text-primary"
  return "bg-foreground/[0.06] text-mac-label-secondary"
}

/** 账户卡左侧的状态图标瓦片：形状 + 颜色一起表达状态，不靠文字也能扫一眼分辨。 */
export const stateTileClass = (state: SyncState): string => {
  if (state === "error") return "bg-destructive/10 text-destructive"
  if (state === "idling") return "bg-success/10 text-success"
  if (ACTIVE_STATES.includes(state)) return "bg-primary/10 text-primary"
  return "bg-foreground/[0.05] text-muted-foreground"
}

/** 账户切换器上的状态圆点：和状态胶囊同一套语义色。 */
export const stateDotClass = (state: SyncState): string => {
  if (state === "error") return "bg-destructive"
  if (state === "idling") return "bg-success"
  if (ACTIVE_STATES.includes(state)) return "bg-primary"
  return "bg-muted-foreground/40"
}

/** 文件夹表「回溯」列的色阶：完成绿、进行中主色、其余弱化。 */
export const backfillTone = (folder: AccountSyncSnapshot["folders"][number]): string => {
  if (folder.backfill) return "font-medium text-primary"
  const label = folderBackfillLabel(folder)
  if (label === "完成") return "text-success"
  if (label === "未开始" || label === "待补") return "text-muted-foreground"
  return "text-muted-foreground/60"
}

export const folderBackfillLabel = (folder: AccountSyncSnapshot["folders"][number]): string => {
  if (folder.backfill) return `${folder.backfill.done} / ${folder.backfill.total}`
  if (folder.backfillUid === null) {
    // 本地与服务端都是空的箱子没有历史可补，游标会一直是 null，不该显示成「未开始」
    return folder.localCount === 0 && folder.serverCount === 0 ? "无历史" : "未开始"
  }
  if (folder.backfillUid < 1) return "完成"
  return "待补"
}

export const folderStatusLabel = (folder: AccountSyncSnapshot["folders"][number]): string => {
  if (folder.busy === "fetching") return "下载中"
  if (folder.busy === "backfilling") return "补全中"
  if (folder.lastSyncAt) return timeAgo(folder.lastSyncAt)
  return folder.enabled ? "待同步" : "未启用"
}

/** 删除守卫被拒时 `last_error` 是 `guard:*`；面板要能看到它，而不是只留在日志里。 */
export const folderErrorLabel = (error: string): string => {
  if (error.startsWith("guard:")) return "已拦截删除"
  return "同步异常"
}

export const folderErrorTitle = (error: string): string => {
  if (error === "guard:empty") return "已阻止一次批量删除（服务器返回空列表）"
  if (error === "guard:mass") return "已阻止一次批量删除（缺失过半）"
  if (error === "guard:incomplete") return "已阻止一次批量删除（扫描不完整）"
  return error
}

export const SYNC_ACCOUNT_KEY = "maildesk.syncStatus.account"

export function readStoredAccount(): string | null {
  try {
    return window.localStorage.getItem(SYNC_ACCOUNT_KEY)
  } catch {
    return null
  }
}
