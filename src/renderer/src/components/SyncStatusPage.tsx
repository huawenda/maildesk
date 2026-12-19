import { reportError } from "@/lib/report-error"
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import { ArrowsClockwise, CopySimple, FolderOpen, Pulse } from "@phosphor-icons/react"
import type { SyncOverview } from "@shared/types"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { DevFirstSyncPanel } from "@/components/DevFirstSyncPanel"
import { Button } from "@/components/ui/button"
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { ScrollArea } from "@/components/ui/scroll-area"
import { SyncAccountCard } from "@/components/sync/SyncAccountCard"
import { SyncEventTimeline } from "@/components/sync/SyncEventTimeline"
import { SyncFolderTable } from "@/components/sync/SyncFolderTable"
import {
  ACTIVE_STATES,
  MODE_LABEL,
  SECURITY_LABEL,
  STATE_LABEL,
  SYNC_ACCOUNT_KEY,
  folderSnapshotLabel,
  passErrorLabel,
  passKindLabel,
  readStoredAccount,
  stateDotClass
} from "@/components/sync/sync-format"
import { ipcErrorMessage, mail } from "@/lib/ipc"
import { getSyncLog, subscribeSyncLog } from "@/lib/sync-log"
import { syncEventAccountId } from "@/lib/sync-events"
import { cn } from "@/lib/utils"

interface SyncStatusPageProps {
  /** 页签是否处于激活状态：只有激活时才轮询 overview，切走就停 */
  active: boolean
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
  const pageRef = useRef<HTMLDivElement>(null)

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
          className="flex size-5 shrink-0 items-center justify-center rounded-[6px] bg-primary/10 text-primary"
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
                  {import.meta.env.DEV ? (
                    <DevFirstSyncPanel
                      accountId={activeAccount.accountId}
                      accountEmail={activeAccount.email}
                    />
                  ) : null}
                  <SyncAccountCard key={activeAccount.accountId} account={activeAccount} />
                  {/* 文件夹表与同步信息是同级卡片：表格不再嵌在账户卡里（2026-12-14） */}
                  <SyncFolderTable account={activeAccount} />
                </>
              ) : null}
            </>
          )}

          <SyncEventTimeline
            events={scopedEvents}
            accountNameOf={(id) => (id ? accountIndex.get(id) ?? id : "")}
            folderNameOf={(id) => folderIndex.byId.get(id) ?? id}
            folderPathOf={(path) => folderIndex.byPath.get(path) ?? path}
          />
        </div>
      </ScrollArea>

      <div className="flex h-7 shrink-0 items-center gap-2 border-t border-mac-separator bg-mac-content-alternate px-4 text-mac-subheadline text-mac-label-secondary">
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
