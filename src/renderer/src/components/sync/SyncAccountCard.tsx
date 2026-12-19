import type { ReactNode } from "react"
import {
  ArrowsClockwise,
  CheckCircle,
  Pulse,
  WarningCircle,
  WifiSlash
} from "@phosphor-icons/react"
import type { AccountSyncSnapshot } from "@shared/types"
import { FirstSyncProgressBlock } from "@/components/FirstSyncProgressBlock"
import { Button } from "@/components/ui/button"
import {
  ACTIVE_STATES,
  CHIP,
  MODE_LABEL,
  SECURITY_LABEL,
  STATE_LABEL,
  clock,
  countdown,
  folderSnapshotLabel,
  fullTime,
  passErrorLabel,
  pathLeaf,
  stateDotClass,
  statePillClass,
  stateTileClass,
  timeAgo
} from "@/components/sync/sync-format"
import { FIRST_SYNC_PHASE_LABEL, type FirstSyncView } from "@/lib/first-sync"
import { useDevFirstSyncOverride } from "@/lib/dev-first-sync"
import { mail } from "@/lib/ipc"
import { reportError } from "@/lib/report-error"
import { cn } from "@/lib/utils"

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
        className={cn(
          "mt-0.5 truncate text-[15px] font-semibold leading-5 tracking-[-0.015em] tabular-nums text-mac-label",
          tone
        )}
      >
        {value}
      </div>
    </div>
  )
}

export function SyncAccountCard({ account }: { account: AccountSyncSnapshot }) {
  const preview = import.meta.env.DEV ? useDevFirstSyncOverride() : null
  const progress = preview ? preview.folderProgress : account.progress
  const bodies = preview ? preview.bodies : account.bodies
  const missingBody = preview ? preview.missingBody : account.totals.missingBody
  const firstView: FirstSyncView | null = preview
    ? {
        phase: preview.phase,
        foldersTotal: preview.foldersTotal,
        foldersDone: preview.foldersDone,
        messagesFetched: preview.messagesFetched,
        backfillDone: preview.backfillDone,
        backfillTotal: preview.backfillTotal,
        paused: preview.paused,
        error: preview.error
      }
    : account.firstSync
      ? {
          phase: account.firstSync.phase,
          foldersTotal: account.firstSync.foldersTotal,
          foldersDone: account.firstSync.foldersDone,
          messagesFetched: account.firstSync.messagesFetched,
          backfillDone: account.firstSync.backfillDone,
          backfillTotal: account.firstSync.backfillTotal,
          paused: account.firstSync.paused,
          error: account.firstSync.error
        }
      : null
  const folderLabelOf = (path: string): string => {
    const folder = account.folders.find((item) => item.path === path)
    return folder ? folderSnapshotLabel(folder) : pathLeaf(path)
  }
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
            "flex size-9 shrink-0 items-center justify-center rounded-[10px]",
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
            {firstView ? (
              <span
                className={cn(
                  CHIP,
                  firstView.paused
                    ? "bg-foreground/[0.06] text-mac-label-secondary"
                    : "bg-primary/10 text-primary"
                )}
              >
                {firstView.paused
                  ? "首次同步 · 已暂停"
                  : `首次同步 · ${FIRST_SYNC_PHASE_LABEL[firstView.phase]}`}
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

      {firstView ? (
        <FirstSyncProgressBlock
          view={firstView}
          folderProgress={progress}
          folderLabelOf={folderLabelOf}
          bodies={bodies}
          missingBody={missingBody}
        />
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
    </section>
  )
}
