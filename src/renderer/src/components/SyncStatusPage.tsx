import { reportError } from "@/lib/report-error"
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react"
import { ArrowsClockwise, CaretRight, CheckCircle, CopySimple, Folder, FolderOpen, Pulse, WarningCircle, WifiSlash } from "@phosphor-icons/react"
import type {
  AccountSyncSnapshot,
  FirstSyncPhase,
  FirstSyncSnapshot,
  FolderSyncSnapshot,
  SyncMode,
  SyncOverview,
  SyncState
} from "@shared/types"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { Progress } from "@/components/ui/progress"
import { ScrollArea } from "@/components/ui/scroll-area"
import { ipcErrorMessage, mail } from "@/lib/ipc"
import { folderRoleLabel } from "@/lib/live"
import { getSyncLog, subscribeSyncLog, type SyncEventLogEntry } from "@/lib/sync-log"
import { syncEventAccountId } from "@/lib/sync-events"
import { cn } from "@/lib/utils"

/** IMAP 路径的最后一段（自建文件夹在侧栏也是按这一段显示）。 */
const pathLeaf = (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() ?? path

/**
 * 文件夹展示名按「侧栏口径」：系统文件夹用中文角色名，自建文件夹只取路径最后一段。
 * 必须只看这个账户自己的文件夹——同步页可以查看非当前侧栏账户，不能借用侧栏映射。
 */
const folderSnapshotLabel = (folder: Pick<FolderSyncSnapshot, "path" | "name" | "role">): string =>
  folderRoleLabel(folder.role) ?? (pathLeaf(folder.path) || folder.name)

interface SyncStatusPageProps {
  /** 页签是否处于激活状态：只有激活时才轮询 overview，切走就停 */
  active: boolean
}

const SECURITY_LABEL: Record<string, string> = {
  tls: "TLS",
  starttls: "STARTTLS",
  "tls-insecure": "TLS（不校验证书）",
  "starttls-insecure": "STARTTLS（不校验证书）",
  none: "不加密"
}

const STATE_LABEL: Record<SyncState, string> = {
  disconnected: "未连接",
  connecting: "正在连接",
  selecting: "正在打开文件夹",
  fetching: "正在下载邮件",
  idling: "已同步",
  error: "同步出错"
}

const ACTIVE_STATES: SyncState[] = ["connecting", "selecting", "fetching"]

const FIRST_SYNC_PHASE_LABEL: Record<FirstSyncPhase, string> = {
  connecting: "正在连接",
  discovering: "正在发现文件夹",
  inbox: "正在下载收件箱",
  folders: "正在下载其他文件夹",
  backfill: "补全历史",
  ready: "已完成",
  error: "失败"
}

const FIRST_SYNC_PERCENT: Record<FirstSyncPhase, number> = {
  connecting: 3,
  discovering: 8,
  inbox: 15,
  folders: 15,
  backfill: 88,
  ready: 100,
  error: 15
}

/** 与列表顶部卡片同一套口径：文件夹阶段按 done/total 推进到 85% 左右。 */
const firstSyncPercent = (first: FirstSyncSnapshot): number =>
  first.phase === "folders" && first.foldersTotal > 0
    ? Math.min(95, 15 + (first.foldersDone / first.foldersTotal) * 70)
    : FIRST_SYNC_PERCENT[first.phase]

/** 最近一次扫描走的增量模式：确认 QRESYNC/CONDSTORE 是否真的生效就看这里。 */
const MODE_LABEL: Record<SyncMode, string> = {
  qresync: "增量 QRESYNC",
  condstore: "增量 CONDSTORE",
  full: "全量扫描",
  reset: "UID 重建",
  noop: "无变化"
}

/** 文件夹表里的窄列口径：CONDSTORE 是这组里最长的，w-20 放得下。 */
const MODE_SHORT: Record<SyncMode, string> = {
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

const passKindLabel = (kind: string): string => PASS_KIND_LABEL[kind] ?? kind

const passErrorLabel = (error: string): string => (error === "interrupted" ? "进程中断" : error)

const timeAgo = (timestamp: number): string => {
  const minutes = Math.max(0, Math.round((Date.now() - timestamp) / 60_000))
  if (minutes < 1) return "刚刚"
  if (minutes < 60) return `${minutes} 分钟前`
  const hours = Math.round(minutes / 60)
  return hours < 24 ? `${hours} 小时前` : `${Math.round(hours / 24)} 天前`
}

const clock = (timestamp: number): string =>
  new Date(timestamp).toLocaleTimeString("zh-CN", { hour12: false })

/** 绝对时刻（悬停提示用）：yyyy/m/d hh:mm:ss，和设置页的同步时间口径一致 */
const fullTime = (timestamp: number): string => {
  const date = new Date(timestamp)
  const pad = (value: number) => String(value).padStart(2, "0")
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

/** 定时器剩余时间：超过一分钟显示 m:ss，否则显示 Ns。 */
const countdown = (at?: number): string => {
  if (!at) return "—"
  const left = Math.max(0, at - Date.now())
  const seconds = Math.ceil(left / 1000)
  if (seconds < 60) return `${seconds}s`
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`
}

/** 状态胶囊 / 徽章共用的一行排版 */
const CHIP = "inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-[2px] text-[11px] font-medium leading-4"

const statePillClass = (state: SyncState): string => {
  if (state === "error") return "bg-destructive/10 text-destructive"
  if (state === "idling") return "bg-success/10 text-success"
  if (ACTIVE_STATES.includes(state)) return "bg-primary/10 text-primary"
  return "bg-foreground/[0.06] text-mac-label-secondary"
}

/** 账户卡左侧的状态图标瓦片：形状 + 颜色一起表达状态，不靠文字也能扫一眼分辨。 */
const stateTileClass = (state: SyncState): string => {
  if (state === "error") return "bg-destructive/10 text-destructive"
  if (state === "idling") return "bg-success/10 text-success"
  if (ACTIVE_STATES.includes(state)) return "bg-primary/10 text-primary"
  return "bg-foreground/[0.05] text-muted-foreground"
}

/** 账户切换器上的状态圆点：和状态胶囊同一套语义色。 */
const stateDotClass = (state: SyncState): string => {
  if (state === "error") return "bg-destructive"
  if (state === "idling") return "bg-success"
  if (ACTIVE_STATES.includes(state)) return "bg-primary"
  return "bg-muted-foreground/40"
}

/** 文件夹表「回溯」列的色阶：完成绿、进行中主色、其余弱化。 */
const backfillTone = (folder: AccountSyncSnapshot["folders"][number]): string => {
  if (folder.backfill) return "font-medium text-primary"
  const label = folderBackfillLabel(folder)
  if (label === "完成") return "text-success"
  if (label === "未开始" || label === "待补") return "text-muted-foreground"
  return "text-muted-foreground/60"
}

const SYNC_ACCOUNT_KEY = "maildesk.syncStatus.account"

function readStoredAccount(): string | null {
  try {
    return window.localStorage.getItem(SYNC_ACCOUNT_KEY)
  } catch {
    return null
  }
}

const folderBackfillLabel = (folder: AccountSyncSnapshot["folders"][number]): string => {
  if (folder.backfill) return `${folder.backfill.done} / ${folder.backfill.total}`
  if (folder.backfillUid === null) {
    // 本地与服务端都是空的箱子没有历史可补，游标会一直是 null，不该显示成「未开始」
    return folder.localCount === 0 && folder.serverCount === 0 ? "无历史" : "未开始"
  }
  if (folder.backfillUid < 1) return "完成"
  return "待补"
}

const folderStatusLabel = (folder: AccountSyncSnapshot["folders"][number]): string => {
  if (folder.busy === "fetching") return "下载中"
  if (folder.busy === "backfilling") return "补全中"
  if (folder.lastSyncAt) return timeAgo(folder.lastSyncAt)
  return folder.enabled ? "待同步" : "未启用"
}

/** 删除守卫被拒时 `last_error` 是 `guard:*`；面板要能看到它，而不是只留在日志里。 */
const folderErrorLabel = (error: string): string => {
  if (error.startsWith("guard:")) return "已拦截删除"
  return "同步异常"
}

const folderErrorTitle = (error: string): string => {
  if (error === "guard:empty") return "已阻止一次批量删除（服务器返回空列表）"
  if (error === "guard:mass") return "已阻止一次批量删除（缺失过半）"
  if (error === "guard:incomplete") return "已阻止一次批量删除（扫描不完整）"
  return error
}

function FolderTable({ account }: { account: AccountSyncSnapshot }) {
  const folders = account.folders.filter((folder) => folder.enabled)

  if (folders.length === 0) {
    return (
      <section className="rounded-xl bg-foreground/[0.05] px-4 py-3 text-mac-subheadline text-mac-label-secondary">
        没有启用的文件夹
      </section>
    )
  }
  return (
    <section className="overflow-hidden rounded-xl bg-foreground/[0.05]">
      <table className="w-full table-fixed border-separate border-spacing-0 text-mac-subheadline">
        {/* 表头用一层淡底，和卡片白底拉开层级 */}
        <thead className="text-mac-label-secondary">
        <tr>
          <th className="h-8 pl-7 pr-2 text-left align-middle text-mac-caption font-semibold leading-8">文件夹</th>
          <th className="h-8 w-14 px-2 text-center align-middle text-mac-caption font-semibold leading-8">本地</th>
          <th
            className="h-8 w-14 px-2 text-center align-middle text-mac-caption font-semibold leading-8"
            title="本次会话最近一次 SELECT / STATUS 看到的服务端封数；重启后第一次扫描前为空"
          >
            服务端
          </th>
          <th className="h-8 w-12 px-2 text-center align-middle text-mac-caption font-semibold leading-8">未读</th>
          <th className="h-8 w-16 px-2 text-center align-middle text-mac-caption font-semibold leading-8">回溯</th>
          <th className="h-8 w-[88px] px-2 text-center align-middle text-mac-caption font-semibold leading-8">模式</th>
          <th className="h-8 w-[72px] px-2 text-center align-middle text-mac-caption font-semibold leading-8">状态</th>
        </tr>
      </thead>
      <tbody>
        {folders.map((folder) => {
          const folderDiff = folder.serverCount === null ? null : folder.serverCount - folder.localCount
          return (
          <tr key={folder.id} className="transition-colors hover:bg-foreground/[0.04] [&>td]:border-t [&>td]:border-foreground/[0.07]">
            <td className="h-7 px-2 align-middle leading-7" title={folder.path}>
              <span className="flex min-w-0 items-center gap-1.5">
                <Folder className="size-3.5 shrink-0 text-muted-foreground/60" />
                <span className="truncate">{folderSnapshotLabel(folder)}</span>
              </span>
            </td>
            <td
              className={cn(
                "h-7 px-2 text-center align-middle tabular-nums leading-7",
                folderDiff !== null && folderDiff < 0 ? "text-muted-foreground" : "text-foreground/80"
              )}
              title={
                folderDiff !== null && folderDiff < 0 ? `本地比服务端多 ${-folderDiff} 封，等待对账清理` : undefined
              }
            >
              {folder.localCount}
            </td>
            <td
              className={cn(
                "h-7 px-2 text-center align-middle tabular-nums leading-7",
                folderDiff !== null && folderDiff > 0 ? "font-semibold text-primary" : "text-muted-foreground"
              )}
              title={folderDiff !== null && folderDiff > 0 ? `服务端比本地多 ${folderDiff} 封，等待拉取` : undefined}
            >
              {folder.serverCount ?? "—"}
            </td>
            <td
              className={cn(
                "h-7 px-2 text-center align-middle tabular-nums leading-7",
                folder.unreadCount > 0 ? "text-foreground/80" : "text-muted-foreground/60"
              )}
            >
              {folder.unreadCount}
            </td>
            <td className={cn("h-7 px-2 text-center align-middle tabular-nums leading-7", backfillTone(folder))}>
              {folderBackfillLabel(folder)}
            </td>
            <td
              className="h-7 truncate px-2 text-center align-middle leading-7"
              title={
                folder.syncMode
                  ? `最近扫描：${MODE_LABEL[folder.syncMode]}${
                      folder.lastScanAt ? ` · ${fullTime(folder.lastScanAt)}` : ""
                    }${folder.highestModseq ? ` · modseq ${folder.highestModseq}` : " · 服务器无 modseq"}${
                      folder.syncEpoch > 0 ? ` · UID 重建 ${folder.syncEpoch} 次` : ""
                    }`
                  : "还没有扫描过这个文件夹"
              }
              aria-label={
                folder.syncMode
                  ? `最近扫描模式 ${MODE_LABEL[folder.syncMode]}`
                  : "还没有扫描过这个文件夹"
              }
            >
              {folder.syncMode ? (
                <span
                  className={cn(
                    "inline-flex h-5 items-center rounded-[5px] px-1.5 text-[11px] font-medium",
                    folder.syncMode === "qresync" || folder.syncMode === "condstore"
                      ? "bg-primary/10 text-primary"
                      : folder.syncMode === "noop"
                        ? "text-mac-label-secondary"
                        : "bg-foreground/[0.06] text-mac-label-secondary"
                  )}
                >
                  {MODE_SHORT[folder.syncMode]}
                </span>
              ) : (
                <span className="text-muted-foreground/60">—</span>
              )}
            </td>
            <td
              className={cn(
                "h-7 truncate px-2 text-center align-middle leading-7",
                folder.busy
                  ? "text-primary"
                  : folder.lastError
                    ? "text-destructive"
                    : "text-muted-foreground"
              )}
              title={
                folder.busy
                  ? folder.busy === "fetching"
                    ? "正在下载这个文件夹的新邮件"
                    : "正在后台补全这个文件夹的历史邮件"
                  : folder.lastError
                    ? folderErrorTitle(folder.lastError)
                    : folder.lastSyncAt
                      ? `上次同步：${fullTime(folder.lastSyncAt)}`
                      : folder.enabled
                        ? "等待首次同步"
                        : "未启用"
              }
            >
              <span className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden
                  className={cn(
                    "size-1.5 rounded-full",
                    folder.busy
                      ? "animate-pulse bg-primary"
                      : folder.lastError
                        ? "bg-destructive"
                        : "bg-muted-foreground/40"
                  )}
                />
                {folder.busy || !folder.lastError ? folderStatusLabel(folder) : folderErrorLabel(folder.lastError)}
              </span>
            </td>
          </tr>
          )
        })}
        </tbody>
      </table>
    </section>
  )
}

function Stat({
  label,
  value,
  tone,
  title
}: {
  label: string
  value: ReactNode
  tone?: string
  title?: string
}) {
  return (
    <div
      className="min-w-0 rounded-[10px] bg-card px-3 py-2.5 shadow-[0_1px_2px_rgb(0_0_0/0.06),0_0_0_0.5px_rgb(0_0_0/0.04)]"
      title={title}
    >
      <div className="truncate text-mac-caption text-mac-label-secondary">{label}</div>
      <div
        className={cn("mt-0.5 truncate text-[15px] font-semibold leading-5 tracking-[-0.015em] tabular-nums text-mac-label", tone)}
      >
        {value}
      </div>
    </div>
  )
}

function AccountCard({ account }: { account: AccountSyncSnapshot }) {
  const progress = account.progress
  const bodies = account.bodies
  const progressFolder = progress ? account.folders.find((folder) => folder.path === progress.folder) : undefined
  const progressLabel = progress
    ? progressFolder
      ? folderSnapshotLabel(progressFolder)
      : pathLeaf(progress.folder)
    : ""
  // 本地 / 服务端汇总：服务端比本地多 = 还有没拉下来的邮件，用主色标出来
  const localTotal = account.folders.reduce((sum, folder) => sum + (folder.enabled ? folder.localCount : 0), 0)
  const serverKnown = account.folders.filter((folder) => folder.enabled && folder.serverCount !== null).length
  const serverTotal = account.folders.reduce(
    (sum, folder) => sum + (folder.enabled && folder.serverCount !== null ? folder.serverCount : 0),
    0
  )
  const pendingFetch = serverTotal - localTotal
  // 最近一轮文件夹扫描（持久化记录）：模式能直接回答「这台服务器有没有走 QRESYNC」。
  // 对账轮没有文件夹（folderId 为空），不能拿来代表引擎模式。
  const lastPass = account.recentPasses.find((pass) => pass.folderId !== "")
  const lastPassFolder = lastPass ? account.folders.find((folder) => folder.id === lastPass.folderId) : undefined
  const lastPassMode = lastPass ? (lastPass.mode ? MODE_LABEL[lastPass.mode] : "未知") : ""
  const lastPassTitle = lastPass
    ? `${lastPassFolder ? folderSnapshotLabel(lastPassFolder) : lastPass.folderId} · ${lastPassMode} · ${clock(
        lastPass.startedAt
      )}${lastPass.durationMs === null ? " · 进行中" : ` · ${lastPass.durationMs} ms`}${
        lastPass.added !== null ? ` · 新增 ${lastPass.added}` : ""
      }${lastPass.fetched !== null ? ` · 取头 ${lastPass.fetched}` : ""}${
        lastPass.error ? ` · ${passErrorLabel(lastPass.error)}` : ""
      }`
    : undefined
  const guardBlocked = account.folders.some((folder) => folder.lastError?.startsWith("guard:"))
  const modeTone =
    lastPass?.mode === "qresync" || lastPass?.mode === "condstore"
      ? "bg-primary/10 text-primary"
      : "bg-muted text-muted-foreground"
  const stateActive = ACTIVE_STATES.includes(account.state)
  const StateIcon =
    account.state === "error"
      ? WarningCircle
      : account.state === "idling"
        ? CheckCircle
        : account.state === "disconnected"
          ? WifiSlash
          : Pulse
  return (
    <section className="flex min-h-0 flex-col rounded-xl bg-foreground/[0.05] px-5 pb-5 pt-4">
      <div className="flex items-start gap-3">
        <span
          className={cn(
            "flex size-9 shrink-0 items-center justify-center rounded-[10px] shadow-[inset_0_0.5px_0_rgb(255_255_255/0.5)]",
            stateTileClass(account.state)
          )}
          aria-hidden
        >
          <StateIcon className={cn("size-[18px]", stateActive && "animate-spin")} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="truncate text-mac-title-3 font-semibold text-mac-label">
              {account.displayName || account.email}
            </span>
            <span className={cn(CHIP, statePillClass(account.state))}>
              <span className={cn("size-1.5 rounded-full", stateDotClass(account.state))} aria-hidden />
              {STATE_LABEL[account.state]}
            </span>
            {account.firstSync ? (
              <span
                className={cn(
                  CHIP,
                  account.firstSync.paused
                    ? "bg-foreground/[0.06] text-mac-label-secondary"
                    : "bg-primary/10 text-primary"
                )}
              >
                {account.firstSync.paused
                  ? "首次同步 · 已暂停"
                  : `首次同步 · ${FIRST_SYNC_PHASE_LABEL[account.firstSync.phase]} ${
                      account.firstSync.foldersDone
                    }/${account.firstSync.foldersTotal}`}
              </span>
            ) : null}
            {lastPass ? (
              <span
                className={cn(CHIP, modeTone)}
                title={lastPassTitle}
                aria-label={`最近扫描模式：${lastPassMode}`}
              >
                {lastPassMode}
              </span>
            ) : null}
            {guardBlocked ? (
              <span
                className={cn(CHIP, "bg-destructive/10 text-destructive")}
                title="删除守卫拦下了一次可疑的批量删除，本地邮件未改动"
              >
                已拦截删除
              </span>
            ) : null}
            {account.backfilling || account.reconciling ? (
              <span className={cn(CHIP, "bg-foreground/[0.06] text-mac-label-secondary")}>
                {account.backfilling ? "后台补全" : "后台对账"}
              </span>
            ) : null}
            {account.archiving ? (
              <span className={cn(CHIP, "bg-primary/10 text-primary")}>归档中</span>
            ) : null}
            {account.emptying ? (
              <span className={cn(CHIP, "bg-primary/10 text-primary")}>清空中</span>
            ) : null}
            {account.nextRetryAt !== undefined ? (
              <span className={cn(CHIP, "bg-destructive/10 text-destructive")}>
                重连 {countdown(account.nextRetryAt)}
              </span>
            ) : null}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-mac-subheadline text-mac-label-secondary">
            <span className="truncate">{account.email}</span>
            <span className="text-mac-label-tertiary">·</span>
            <span className="tabular-nums">
              {account.host}:{account.port}
            </span>
            <span className="text-mac-label-tertiary">·</span>
            <span>{SECURITY_LABEL[account.security] ?? account.security}</span>
          </div>
        </div>
        {account.state === "error" || account.state === "disconnected" ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() =>
              void mail.sync
                .reconnect(account.accountId)
                .catch((error) => reportError("重连失败", error))
            }
            className="h-6 shrink-0 rounded-md px-2.5"
          >
            <ArrowsClockwise className="size-3" /> 重连
          </Button>
        ) : null}
      </div>

      {account.error ? (
        <div className="mt-3 rounded-xl bg-destructive/[0.08] px-3.5 py-2.5 text-[12px] text-destructive">
          {account.error}
        </div>
      ) : null}

      {account.firstSync ? (
        <div
          className="mt-3 rounded-[10px] bg-card px-3.5 py-3 shadow-[0_1px_2px_rgb(0_0_0/0.06),0_0_0_0.5px_rgb(0_0_0/0.04)]"
        >
          <div className="flex flex-wrap items-center gap-2 text-mac-subheadline">
            <span className="font-semibold text-foreground">首次同步</span>
            <span
              className={cn(
                "rounded-full px-2 py-[2px] text-[11px] font-medium leading-4",
                account.firstSync.paused
                  ? "bg-foreground/[0.06] text-muted-foreground"
                  : "bg-primary/10 text-primary"
              )}
            >
              {account.firstSync.paused ? "已暂停" : FIRST_SYNC_PHASE_LABEL[account.firstSync.phase]}
            </span>
            <span className="ml-auto tabular-nums text-muted-foreground">
              {account.firstSync.foldersDone} / {account.firstSync.foldersTotal} · 已落库{" "}
              {account.firstSync.messagesFetched} 封
            </span>
          </div>
          <Progress
            value={firstSyncPercent(account.firstSync)}
            aria-label="首次同步进度"
            className={cn(
              "mt-2 [&_[data-slot=progress-track]]:h-1.5 [&_[data-slot=progress-track]]:rounded-full [&_[data-slot=progress-track]]:bg-primary/15 [&_[data-slot=progress-track]]:shadow-none [&_[data-slot=progress-indicator]]:rounded-full",
              account.firstSync.paused
                ? "[&_[data-slot=progress-indicator]]:bg-muted-foreground"
                : "[&_[data-slot=progress-indicator]]:bg-primary"
            )}
          />
        </div>
      ) : null}

      <div className="mt-3.5 grid grid-cols-2 gap-1.5 sm:grid-cols-3 lg:grid-cols-5">
        <Stat
          label="上次同步"
          value={account.lastSyncAt ? timeAgo(account.lastSyncAt) : "—"}
          title={account.lastSyncAt ? fullTime(account.lastSyncAt) : undefined}
        />
        <Stat label="本地" value={`${localTotal} 封`} title="已启用的文件夹里本地已落库的邮件总数" />
        <Stat
          label="服务端"
          value={serverKnown > 0 ? `${serverTotal} 封` : "—"}
          tone={pendingFetch > 0 ? "font-medium text-primary" : undefined}
          title={
            serverKnown === 0
              ? "本次会话还没扫描过服务端"
              : pendingFetch > 0
                ? `服务端比本地多 ${pendingFetch} 封，正在/等待拉取`
                : pendingFetch < 0
                  ? `本地比服务端多 ${-pendingFetch} 封，等待对账清理`
                  : "本地与服务端一致"
          }
        />
        <Stat label="未读" value={account.totals.unread} />
        <Stat label="缺正文" value={account.totals.missingBody} />
        <Stat label="队列" value={account.pendingTasks} title="还没跑完的同步队列任务数" />
        <Stat label="待推送" value={account.pendingFlags} title="待推送到服务器的已读 / 未读" />
        <Stat
          label="待认领移动"
          value={account.pendingMoves}
          tone={account.pendingMoves > 0 ? "font-medium text-primary" : undefined}
          title="无 UIDPLUS 的移动已在本机改好文件夹，等待对账在目标箱回填真实 UID"
        />
        <Stat label="轮询" value={countdown(account.nextPollAt)} title="定时轻量检查新邮件" />
        <Stat label="对账" value={countdown(account.nextReconcileAt)} title="定时与服务端核对删除 / 移动 / 已读" />
      </div>

      {progress ? (
        <div className="mt-2">
          <div className="flex items-center justify-between text-mac-subheadline text-muted-foreground">
            <span className="min-w-0 truncate">{progressLabel}</span>
            <span className="shrink-0 tabular-nums">
              {progress.fetched} / {progress.total || "?"}
            </span>
          </div>
          <Progress
            value={Math.min(100, progress.total ? Math.round((progress.fetched / progress.total) * 100) : 0)}
            aria-label={`${progressLabel}进度`}
            className="mt-1.5 [&_[data-slot=progress-track]]:h-1.5 [&_[data-slot=progress-track]]:rounded-full [&_[data-slot=progress-track]]:bg-primary/15 [&_[data-slot=progress-track]]:shadow-none [&_[data-slot=progress-indicator]]:rounded-full [&_[data-slot=progress-indicator]]:bg-primary"
          />
        </div>
      ) : null}

      {/* 正文补齐：跑着就画进度条；只有缺口没进度时明确告诉用户「还在排队」 */}
      {bodies ? (
        <div className="mt-1.5">
          <div className="flex items-center justify-between text-mac-subheadline text-muted-foreground">
            <span>下载正文</span>
            <span className="tabular-nums">
              {bodies.done} / {bodies.total}
            </span>
          </div>
          <Progress
            value={Math.min(100, bodies.total ? Math.round((bodies.done / bodies.total) * 100) : 0)}
            aria-label="正文下载进度"
            className="mt-1.5 [&_[data-slot=progress-track]]:h-1.5 [&_[data-slot=progress-track]]:rounded-full [&_[data-slot=progress-track]]:bg-primary/15 [&_[data-slot=progress-track]]:shadow-none [&_[data-slot=progress-indicator]]:rounded-full [&_[data-slot=progress-indicator]]:bg-primary"
          />
        </div>
      ) : account.totals.missingBody > 0 ? (
        <div className="mt-1.5 flex items-center justify-between text-mac-subheadline text-muted-foreground">
          <span>下载正文</span>
          <span className="tabular-nums">排队中 · 缺 {account.totals.missingBody} 封</span>
        </div>
      ) : null}
    </section>
  )
}

function EventRow({
  entry,
  accountOf,
  folderOf,
  pathOf
}: {
  entry: SyncEventLogEntry
  accountOf: (accountId?: string) => string
  folderOf: (folderId: string) => string
  pathOf: (path: string) => string
}) {
  const event = entry.event
  let text = ""
  let tone: "muted" | "active" | "error" | "success" = "muted"
  switch (event.type) {
    case "state": {
      const folder = event.status.folder ? `（${pathOf(event.status.folder)}）` : ""
      text = `状态 → ${STATE_LABEL[event.status.state]}${folder}${
        event.status.error ? `（${event.status.error}）` : ""
      }`
      tone =
        event.status.state === "error"
          ? "error"
          : event.status.state === "idling"
            ? "success"
            : ACTIVE_STATES.includes(event.status.state)
              ? "active"
              : "muted"
      break
    }
    case "progress":
      text = `${pathOf(event.folder)} 下载 ${event.fetched} / ${event.total ?? "?"}`
      tone = "active"
      break
    case "bodies":
      text = `正文 ${event.done} / ${event.total}${event.finished ? " · 完成" : ""}`
      tone = "active"
      break
    case "messages": {
      const folder = folderOf(event.folderId)
      text =
        event.added > 0
          ? `${folder} 新增 ${event.added} 封`
          : event.bodiesDone
            ? `${folder} 正文已写入`
            : `${folder} 列表已刷新`
      break
    }
    case "reconcile":
      text = `对账：新增 ${event.added} · 删除 ${event.removed} · 移动 ${event.moved} · 已读 ${event.flags}${
        event.folders ? ` · 文件夹 ${event.folders}` : ""
      }`
      break
    case "guard":
      text = `已阻止 ${pathOf(event.folder)} 的批量删除（${
        event.reason === "empty"
          ? "服务器返回空列表"
          : event.reason === "mass"
            ? "缺失过半"
            : "扫描不完整"
      }）`
      tone = "error"
      break
    case "recipients":
      text = `收件人姓名修正 ${event.updated} 封`
      break
    case "backfill":
      text = `补全 ${pathOf(event.folder)} ${event.done} / ${event.total}${event.finished ? " · 完成" : ""}`
      tone = "active"
      break
    case "folders":
      text = `文件夹清单已更新 · 新增 ${event.added} · 删除 ${event.removed}`
      tone = event.removed > 0 ? "error" : "muted"
      break
    case "first-sync": {
      const folder = event.folder ? `（${pathOf(event.folder)}）` : ""
      text = `首次同步 → ${FIRST_SYNC_PHASE_LABEL[event.phase]}${folder} · ${event.foldersDone} / ${event.foldersTotal} · 已落库 ${event.messagesFetched} 封${
        event.paused ? " · 已暂停" : ""
      }`
      tone = event.done ? "success" : event.error ? "error" : "active"
      break
    }
    case "archive":
      text = `归档：成功 ${event.archived} 封 · 跳过 ${event.skipped} 封 · 失败 ${event.failed} 封`
      tone = event.failed > 0 ? "error" : event.archived > 0 ? "success" : "muted"
      break
  }
  const accountId = syncEventAccountId(event)
  const account = accountOf(accountId)
  return (
    <div className="flex gap-2.5 py-[3px] text-mac-subheadline leading-5">
      <span className="w-14 shrink-0 pt-px text-right font-mono text-[11px] tabular-nums text-muted-foreground/80">
        {clock(entry.at)}
      </span>
      <span className="relative flex w-1.5 shrink-0 justify-center self-stretch" aria-hidden>
        <span
          className={cn(
            "mt-[7px] size-1.5 rounded-full",
            tone === "error"
              ? "bg-destructive"
              : tone === "success"
                ? "bg-success"
                : tone === "active"
                  ? "bg-primary"
                  : "bg-muted-foreground/35"
          )}
        />
      </span>
      <span
        className={cn(
          "min-w-0 flex-1",
          tone === "error"
            ? "text-destructive"
            : tone === "muted"
              ? "text-muted-foreground"
              : "text-foreground"
        )}
      >
        {account ? <span className="text-muted-foreground">{account} · </span> : null}
        {text}
      </span>
    </div>
  )
}

export function SyncStatusPage({ active }: SyncStatusPageProps) {
  // 时间线来自模块级 store：订阅只发生在同步页签内部，App 不再因每条同步事件重渲染
  const events = useSyncExternalStore(subscribeSyncLog, getSyncLog)
  const [overview, setOverview] = useState<SyncOverview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [logPath, setLogPath] = useState("")
  const [version, setVersion] = useState("")
  const [copied, setCopied] = useState(false)
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(readStoredAccount)
  const [eventsOpen, setEventsOpen] = useState(false)
  const pageRef = useRef<HTMLDivElement>(null)
  const timelineRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!active) return
    let cancelled = false
    const load = () => {
      mail.sync
        .overview()
        .then((data) => {
          if (cancelled) return
          setOverview(data)
          setError(null)
        })
        .catch((cause) => {
          if (!cancelled) setError(ipcErrorMessage(cause))
        })
    }
    load()
    const timer = window.setInterval(load, 1000)
    void mail.app.logPath().then((path) => {
      if (!cancelled) setLogPath(path)
    }).catch((error) => reportError("读取日志路径失败", error, { quiet: true }))
    void mail.app.getInfo().then((info) => {
      if (!cancelled) setVersion(info.version)
    }).catch((error) => reportError("读取版本信息失败", error, { quiet: true }))
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [active])

  const accounts = overview?.accounts ?? []
  const busy = accounts.some((account) => ACTIVE_STATES.includes(account.state))
  const summary =
    accounts.length === 0
      ? "还没有配置账户"
      : `${accounts.length} 个账户${busy ? " · 正在同步" : ""}`
  const healthy = accounts.length > 0 && accounts.every((account) => account.state === "idling")
  const hasError = accounts.some((account) => account.state === "error")
  const switcher = accounts.length > 1
  const activeAccount = accounts.find((account) => account.accountId === selectedAccountId) ?? accounts[0] ?? null

  // 选中的账户被删掉 / 首次打开：回落到第一个账户
  useEffect(() => {
    if (accounts.length === 0) return
    if (!selectedAccountId || !accounts.some((account) => account.accountId === selectedAccountId)) {
      setSelectedAccountId(accounts[0].accountId)
    }
  }, [accounts, selectedAccountId])

  useEffect(() => {
    if (!selectedAccountId) return
    try {
      window.localStorage.setItem(SYNC_ACCOUNT_KEY, selectedAccountId)
    } catch {
      // 隐私模式写不进去不影响功能
    }
  }, [selectedAccountId])

  // 只显示当前账户的事件：单账户时也要过滤——本次会话里删除过的账户会留下事件，
  // 不过滤的话它们会混进剩下账户的时间线（2026-12-14）
  const scopedEvents = useMemo(() => {
    if (!activeAccount) return events
    return events.filter(({ event }) => {
      const accountId = syncEventAccountId(event)
      return !accountId || accountId === activeAccount.accountId
    })
  }, [events, activeAccount?.accountId])

  const folderIndex = useMemo(() => {
    const byId = new Map<string, string>()
    const byPath = new Map<string, string>()
    for (const account of accounts) {
      for (const folder of account.folders) {
        byId.set(folder.id, folderSnapshotLabel(folder))
        byPath.set(folder.path, folderSnapshotLabel(folder))
      }
    }
    return { byId, byPath }
  }, [accounts])

  const accountIndex = useMemo(() => {
    const map = new Map<string, string>()
    for (const account of accounts) map.set(account.accountId, account.displayName || account.email)
    return map
  }, [accounts])

  const diagnostics = useMemo(() => {
    if (!overview) return ""
    const lines = [
      `MailDesk ${version}`,
      `生成时间 ${new Date(overview.generatedAt).toLocaleString("zh-CN")}`,
      `事件循环 p95 ${overview.eventLoop.p95} ms · max ${overview.eventLoop.max} ms（窗口 ${Math.round(
        overview.eventLoop.windowMs / 1000
      )}s，样本 ${overview.eventLoop.samples}）`
    ]
    for (const account of overview.accounts) {
      const lastPass = account.recentPasses.find((pass) => pass.folderId !== "")
      lines.push(
        "",
        `[${account.email}] ${STATE_LABEL[account.state]}${account.error ? ` - ${account.error}` : ""}`,
        `服务器 ${account.host}:${account.port} ${SECURITY_LABEL[account.security] ?? account.security}`,
        `队列 ${account.pendingTasks} / 待推送已读 ${account.pendingFlags} / 待认领移动 ${account.pendingMoves} / 缺正文 ${account.totals.missingBody}`,
        `最近扫描 ${
          lastPass
            ? `${passKindLabel(lastPass.kind)} ${lastPass.mode ? MODE_LABEL[lastPass.mode] : "未知模式"} ${
                lastPass.durationMs ?? "?"
              }ms 新增 ${lastPass.added ?? "-"} 取头 ${lastPass.fetched ?? "-"}${
                lastPass.error ? ` 错误 ${passErrorLabel(lastPass.error)}` : ""
              }`
            : "—"
        }`
      )
      for (const folder of account.folders) {
        lines.push(
          `  ${folder.enabled ? "" : "(隐藏) "}${folder.path} 本地 ${folder.localCount} 服务端 ${
            folder.serverCount ?? "?"
          } 未读 ${folder.unreadCount} 游标 ${folder.lastSyncedUid}/${folder.uidNext ?? "?"} 回溯 ${
            folder.backfillUid ?? "未开始"
          } 模式 ${folder.syncMode ? MODE_LABEL[folder.syncMode] : "-"} 重建 ${folder.syncEpoch} 次 扫描 ${
            folder.lastScanAt ? new Date(folder.lastScanAt).toLocaleTimeString("zh-CN", { hour12: false }) : "-"
          } modseq ${folder.highestModseq ?? "-"} 错误 ${folder.lastError ?? "-"}`
        )
      }
      if (account.recentPasses.length > 0) {
        lines.push("  最近扫描记录:")
        for (const pass of account.recentPasses) {
          const folder = account.folders.find((item) => item.id === pass.folderId)
          const modeText =
            pass.folderId === "" ? "" : pass.mode ? ` ${MODE_LABEL[pass.mode]}` : " 未知模式"
          lines.push(
            `    ${new Date(pass.startedAt).toLocaleTimeString("zh-CN", { hour12: false })} ${passKindLabel(
              pass.kind
            )} ${folder?.path ?? (pass.folderId === "" ? "全部文件夹" : pass.folderId)}${modeText} ${
              pass.durationMs ?? "?"
            }ms${pass.added !== null ? ` 新增 ${pass.added}` : ""}${
              pass.fetched !== null ? ` 取头 ${pass.fetched}` : ""
            }${pass.error ? ` 错误 ${passErrorLabel(pass.error)}` : ""}`
          )
        }
      }
    }
    return lines.join("\n")
  }, [overview, version])

  const copy = async () => {
    if (!diagnostics) return
    try {
      await navigator.clipboard.writeText(diagnostics)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      setError("复制失败，请重试")
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-card">
      <div className="mac-material-titlebar flex h-11 shrink-0 items-center gap-2 border-b border-mac-separator px-4">
        <span
          className="flex size-5 shrink-0 items-center justify-center rounded-[6px] bg-primary/10 text-primary shadow-[inset_0_0.5px_0_rgb(255_255_255/0.5)]"
          aria-hidden
        >
          <Pulse className="size-3" />
        </span>
        <span className="text-mac-headline font-semibold text-mac-label">同步状态</span>
        <span className="flex min-w-0 items-center gap-1.5 truncate rounded-full bg-foreground/[0.05] px-2 py-0.5 text-mac-caption text-mac-label-secondary">
          <span
            aria-hidden
            className={cn(
              "size-1.5 shrink-0 rounded-full",
              hasError
                ? "bg-destructive"
                : busy
                  ? "animate-pulse bg-primary"
                  : healthy
                    ? "bg-success"
                    : "bg-muted-foreground/40"
            )}
          />
          <span className="truncate">{summary}</span>
        </span>
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => void copy()}
            className="h-6 rounded-md px-2.5"
          >
            <CopySimple className="size-3" />
            {copied ? "已复制" : "复制诊断"}
          </Button>
          <Button
            type="button"
            variant="tinted"
            size="sm"
            onClick={() => void mail.sync.now().catch((error) => reportError("立即同步失败", error))}
            disabled={busy}
            className="h-6 rounded-md px-2.5"
          >
            <ArrowsClockwise className={cn("size-3", busy && "animate-spin text-mac-accent")} />
            立即同步
          </Button>
        </div>
      </div>

      <ScrollArea className="min-h-0 flex-1" viewportRef={pageRef}>
        {/* 同步内容是诊断信息，不需要铺满整个画布：居中版心，最多 880px */}
        <div className="mx-auto flex w-full max-w-[880px] flex-col gap-3 px-6 py-5">
          {error ? (
            <Alert variant="destructive" className="px-3 py-2">
              <AlertDescription className="text-mac-subheadline">{error}</AlertDescription>
            </Alert>
          ) : null}

          {accounts.length === 0 ? (
            <Empty className="h-40 gap-1 rounded-xl bg-foreground/[0.05] p-0 text-mac-label-secondary">
              <EmptyHeader>
                <EmptyTitle className="text-mac-body font-normal text-mac-label-secondary">
                  还没有配置账户
                </EmptyTitle>
              </EmptyHeader>
            </Empty>
          ) : (
            <>
              {switcher ? (
                <div
                  className="flex flex-wrap items-center gap-0.5 self-start rounded-[8px] bg-mac-control p-0.5"
                  role="group"
                  aria-label="选择账户"
                >
                  {accounts.map((account) => {
                    const current = activeAccount?.accountId === account.accountId
                    return (
                      <button
                        key={account.accountId}
                        type="button"
                        aria-pressed={current}
                        onClick={() => setSelectedAccountId(account.accountId)}
                        className={cn(
                          "flex h-6 max-w-[240px] items-center gap-1.5 rounded-mac-control px-2.5 text-mac-caption transition-colors",
                          current
                            ? "bg-card font-medium text-mac-label shadow-[0_1px_2px_rgb(0_0_0/0.12),0_0_0_0.5px_rgb(0_0_0/0.06)]"
                            : "text-mac-label-secondary hover:text-mac-label"
                        )}
                        title={account.email}
                      >
                        <span
                          className={cn("size-1.5 shrink-0 rounded-full", stateDotClass(account.state))}
                          aria-hidden
                        />
                        <span className="truncate">{account.displayName || account.email}</span>
                        {account.firstSync ? (
                          <span className="shrink-0 tabular-nums text-mac-subheadline text-muted-foreground">
                            {account.firstSync.paused
                              ? "暂停"
                              : `${account.firstSync.foldersDone}/${account.firstSync.foldersTotal}`}
                          </span>
                        ) : null}
                      </button>
                    )
                  })}
                </div>
              ) : null}
              {activeAccount ? (
                <>
                  <AccountCard key={activeAccount.accountId} account={activeAccount} />
                  {/* 文件夹表与同步信息是同级卡片：表格不再嵌在账户卡里（2026-12-14） */}
                  <FolderTable account={activeAccount} />
                </>
              ) : null}
            </>
          )}

          <section className="flex min-h-0 flex-col overflow-hidden rounded-xl bg-foreground/[0.05]">
            <button
              type="button"
              onClick={() => setEventsOpen((open) => !open)}
              className="flex shrink-0 items-center gap-2 px-4 py-2.5 text-left transition-colors hover:bg-foreground/[0.04]"
              aria-expanded={eventsOpen}
            >
              <span
                className={cn(
                  "flex size-5 shrink-0 items-center justify-center rounded-[6px] transition-colors",
                  eventsOpen ? "bg-primary/10 text-primary" : "bg-foreground/[0.06] text-mac-label-secondary"
                )}
              >
                <CaretRight
                  className={cn("size-3 shrink-0 transition-transform", eventsOpen && "rotate-90")}
                />
              </span>
              <span className="text-mac-body font-medium text-foreground">最近事件</span>
              <span className="rounded-full bg-foreground/[0.06] px-1.5 py-0.5 text-mac-caption tabular-nums text-mac-label-secondary">
                {scopedEvents.length} 条 · 仅本次会话
              </span>
            </button>
            {eventsOpen ? (
              <>
                <ScrollArea
                  className="max-h-[320px] min-h-[64px] border-t border-foreground/[0.07]"
                  viewportRef={timelineRef}
                  viewportClassName="px-4 pb-3 pt-2"
                >
                  <div>
                    {scopedEvents.length === 0 ? (
                      <div className="py-2 text-mac-caption text-mac-label-secondary">还没有收到同步事件</div>
                    ) : (
                      [...scopedEvents]
                        .slice(-80)
                        .reverse()
                        .map((entry, index) => (
                          <EventRow
                            key={`${entry.at}-${index}`}
                            entry={entry}
                            accountOf={(id) => (id ? accountIndex.get(id) ?? id : "")}
                            folderOf={(id) => folderIndex.byId.get(id) ?? id}
                            pathOf={(path) => folderIndex.byPath.get(path) ?? path}
                          />
                        ))
                    )}
                  </div>
                </ScrollArea>
              </>
            ) : null}
          </section>
        </div>
      </ScrollArea>

      <div className="flex h-9 shrink-0 items-center gap-2 border-t border-mac-separator bg-mac-content-alternate px-4 text-mac-subheadline text-mac-label-secondary">
        <span className="truncate font-mono text-[11px]" title={logPath}>
          {logPath ? `日志 ${logPath}` : "日志路径读取中…"}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => void mail.app.openLogFolder().catch((error) => reportError("打开日志文件夹失败", error))}
          className="shrink-0"
        >
          <FolderOpen className="size-3" /> 打开目录
        </Button>
        <span className="ml-auto flex shrink-0 items-center gap-2.5">
        <span className="flex items-center gap-1.5 tabular-nums">
          <span className="size-1.5 rounded-full bg-success animate-pulse" aria-hidden />
          1s 自动刷新
        </span>
        {overview && overview.eventLoop.samples > 0 ? (
          <span
            className={cn(
              "rounded-full bg-foreground/[0.06] px-2 py-0.5 text-mac-caption tabular-nums",
              overview.eventLoop.p95 > 50 && "bg-destructive/10 font-medium text-destructive"
            )}
            title={`主进程事件循环延迟（最近 ${Math.round(
              overview.eventLoop.windowMs / 1000
            )}s）：p50 ${overview.eventLoop.p50}ms · p95 ${overview.eventLoop.p95}ms · p99 ${
              overview.eventLoop.p99
            }ms · max ${overview.eventLoop.max}ms`}
          >
            事件循环 p95 {overview.eventLoop.p95}ms
          </span>
        ) : null}
        </span>
      </div>
    </div>
  )
}
