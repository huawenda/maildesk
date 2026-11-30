import { useEffect, useMemo, useRef, useState } from "react"
import {
  ArrowsClockwise,
  CheckCircle,
  Copy,
  FolderOpen,
  Info,
  MinusCircle,
  Pulse,
  WarningCircle,
  X,
  XCircle
} from "@phosphor-icons/react"
import type {
  Account,
  DiagnosticCheck,
  DiagnosticProgress,
  DiagnosticReport,
  DiagnosticStatus
} from "@shared/types"
import { OverlayScrollbar } from "@/components/OverlayScrollbar"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { mail } from "@/lib/ipc"
import { cn } from "@/lib/utils"

const STAGES = [
  { id: "environment", label: "账户与环境" },
  { id: "dns", label: "DNS 解析" },
  { id: "tcp", label: "TCP 连接" },
  { id: "tls", label: "TLS 握手 / 证书" },
  { id: "imap", label: "IMAP 登录" },
  { id: "capabilities", label: "能力清单" },
  { id: "namespace", label: "命名空间" },
  { id: "folders", label: "文件夹清单" },
  { id: "inbox-status", label: "INBOX STATUS" },
  { id: "select", label: "SELECT INBOX" },
  { id: "noop", label: "NOOP 延迟" },
  { id: "fetch", label: "FETCH 头部" },
  { id: "transfer", label: "传输速度" },
  { id: "quota", label: "QUOTA 容量" },
  { id: "sessions", label: "并发会话" }
]

const STATUS_META: Record<
  DiagnosticStatus,
  { label: string; icon: typeof CheckCircle; text: string; dot: string }
> = {
  ok: { label: "正常", icon: CheckCircle, text: "text-success", dot: "bg-success" },
  warn: { label: "注意", icon: WarningCircle, text: "text-warning", dot: "bg-warning" },
  fail: { label: "失败", icon: XCircle, text: "text-destructive", dot: "bg-destructive" },
  skip: { label: "跳过", icon: MinusCircle, text: "text-muted-foreground", dot: "bg-ink-faint" }
}

const GROUP_ORDER = ["环境与账户", "连接链路", "IMAP 服务", "文件夹", "性能", "并发"]

const SECONDARY_BUTTON =
  "flex h-8 items-center gap-1.5 rounded-md bg-foreground/[0.05] px-3 text-[12.5px] text-foreground transition-colors hover:bg-foreground/[0.08] disabled:opacity-45"

function statusOfCheck(check: DiagnosticCheck | undefined): DiagnosticStatus | null {
  return check?.status ?? null
}

export function ServerDiagnosticsDialog({
  open,
  onOpenChange,
  accounts,
  activeAccountId
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  accounts: Account[]
  activeAccountId: string | null
}) {
  const [accountId, setAccountId] = useState(activeAccountId ?? accounts[0]?.id ?? "")
  const [running, setRunning] = useState(false)
  const [checks, setChecks] = useState<DiagnosticCheck[]>([])
  const [activeStage, setActiveStage] = useState<string | null>(null)
  const [step, setStep] = useState({ index: 0, total: STAGES.length })
  const [report, setReport] = useState<DiagnosticReport | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [elapsed, setElapsed] = useState(0)
  const [copied, setCopied] = useState(false)
  const bodyRef = useRef<HTMLDivElement>(null)

  // 账户变化：优先跟随当前账户，但用户手动选了就保留
  useEffect(() => {
    if (!open) return
    setAccountId((current) => current || activeAccountId || accounts[0]?.id || "")
  }, [open, activeAccountId, accounts])

  useEffect(() => {
    if (!open) return
    const off = mail.diagnostics.onProgress((progress: DiagnosticProgress) => {
      setActiveStage(progress.stage)
      setStep({ index: progress.index, total: progress.total })
      if (progress.check) {
        const check = progress.check
        setChecks((current) =>
          current.some((item) => item.id === check.id)
            ? current.map((item) => (item.id === check.id ? check : item))
            : [...current, check]
        )
      }
    })
    return off
  }, [open])

  useEffect(() => {
    if (!running) return
    const startedAt = Date.now()
    const timer = window.setInterval(() => setElapsed(Date.now() - startedAt), 500)
    return () => window.clearInterval(timer)
  }, [running])

  // 每次开始/结束都回到顶部：结果很长，结束时停在底部会看不到汇总和第一组检查
  useEffect(() => {
    bodyRef.current?.scrollTo({ top: 0 })
  }, [report, running])

  const start = async () => {
    if (!accountId || running) return
    setRunning(true)
    setChecks([])
    setReport(null)
    setError(null)
    setActiveStage(null)
    setStep({ index: 0, total: STAGES.length })
    setElapsed(0)
    try {
      const result = await mail.diagnostics.run(accountId)
      setReport(result)
      setChecks(result.checks)
      setStep({ index: STAGES.length, total: STAGES.length })
      if (result.canceled) setError("诊断已取消（日志里保留了已完成的检查）")
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : String(failure)
      if (!/canceled/i.test(message)) setError(message.replace(/^Error invoking remote method '[^']+':\s*/, ""))
    } finally {
      setRunning(false)
      setActiveStage(null)
    }
  }

  const cancel = () => {
    void mail.diagnostics.cancel()
  }

  const close = () => {
    if (running) cancel()
    onOpenChange(false)
  }

  const copyReport = async () => {
    if (!report) return
    await mail.diagnostics.copyText(JSON.stringify(report, null, 2))
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1800)
  }

  const groups = useMemo(() => {
    const map = new Map<string, DiagnosticCheck[]>()
    for (const check of checks) {
      const list = map.get(check.group) ?? []
      list.push(check)
      map.set(check.group, list)
    }
    return [...map.entries()].sort(
      ([a], [b]) => (GROUP_ORDER.indexOf(a) + 1 || 99) - (GROUP_ORDER.indexOf(b) + 1 || 99)
    )
  }, [checks])

  const summary = useMemo(() => {
    if (report) return report.summary
    const result = { ok: 0, warn: 0, fail: 0, skip: 0 }
    for (const check of checks) result[check.status] += 1
    return result
  }, [report, checks])

  const duration = report?.durationMs ?? (running ? elapsed : 0)
  const stageStatus = (id: string) => statusOfCheck(checks.find((check) => check.id === id))
  const hasContent = running || checks.length > 0 || report !== null

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : close())}>
      <DialogContent
        aria-describedby={undefined}
        className="h-[640px] w-[900px] max-w-[calc(100vw-48px)] overflow-hidden p-0"
      >
        <div className="relative flex h-full min-h-0 flex-col">
          <div className="flex shrink-0 items-start gap-3 border-b border-table-line px-6 pb-4 pt-5">
            <div className="flex size-9 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <Pulse className="size-5" />
            </div>
            <div className="min-w-0 flex-1">
              <DialogTitle className="text-[17px] font-semibold leading-6">
                服务器健康诊断
              </DialogTitle>
              <div className="mt-0.5 truncate text-[12px] text-muted-foreground">
                用标准 IMAP 命令逐项体检服务器特性，报告同时写入日志目录
              </div>
            </div>
            <button
              type="button"
              aria-label="关闭"
              onClick={close}
              className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-row-hover hover:text-foreground"
            >
              <X className="size-4" />
            </button>
          </div>

          <div className="flex shrink-0 items-center gap-2 border-b border-table-line bg-foreground/[0.02] px-6 py-3">
            {accounts.length > 1 ? (
              <Select value={accountId} onValueChange={setAccountId}>
                <SelectTrigger size="sm" className="h-8 w-56 text-[12.5px]" aria-label="诊断账户">
                  <SelectValue placeholder="选择账户" />
                </SelectTrigger>
                <SelectContent>
                  {accounts.map((account) => (
                    <SelectItem key={account.id} value={account.id}>
                      {account.email}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <span className="flex h-8 items-center text-[12.5px] text-muted-foreground">
                {accounts[0]?.email ?? "还没有配置账户"}
              </span>
            )}
            <button
              type="button"
              onClick={running ? cancel : start}
              disabled={!accountId || accounts.length === 0}
              className={cn(
                "flex h-8 items-center gap-1.5 rounded-md px-3 text-[12.5px] font-medium transition-opacity",
                running
                  ? "bg-foreground/[0.06] text-foreground hover:bg-foreground/[0.09]"
                  : "bg-primary text-primary-foreground hover:opacity-90"
              )}
            >
              {running ? (
                <>
                  <ArrowsClockwise className="size-3.5 animate-spin" /> 取消诊断
                </>
              ) : (
                <>
                  <Pulse className="size-3.5" /> 开始诊断
                </>
              )}
            </button>
            {running ? (
              <span className="text-[11.5px] tabular-nums text-muted-foreground">
                {Math.min(step.index, STAGES.length)} / {STAGES.length}
              </span>
            ) : null}
            <span className="ml-auto flex items-center gap-2">
              <button
                type="button"
                onClick={copyReport}
                disabled={!report}
                className={SECONDARY_BUTTON}
              >
                <Copy className="size-3.5" /> {copied ? "已复制" : "复制报告"}
              </button>
              <button
                type="button"
                onClick={() => void mail.app.openLogFolder()}
                className={SECONDARY_BUTTON}
              >
                <FolderOpen className="size-3.5" /> 打开日志目录
              </button>
            </span>
          </div>

          <div className="flex min-h-0 flex-1">
            <aside className="scrollbar-overlay flex w-52 shrink-0 flex-col gap-px overflow-y-auto border-r border-table-line p-3">
              {STAGES.map((stage, index) => {
                const status = stageStatus(stage.id)
                const meta = status ? STATUS_META[status] : null
                const Icon = meta?.icon
                const active = activeStage === stage.id && running
                return (
                  <div
                    key={stage.id}
                    className={cn(
                      "flex h-7 shrink-0 items-center gap-2 rounded-md px-2 text-[12px] transition-colors",
                      active
                        ? "bg-foreground/[0.06] font-medium text-foreground"
                        : status
                          ? "text-foreground"
                          : "text-muted-foreground"
                    )}
                  >
                    {Icon ? (
                      <Icon className={cn("size-3.5 shrink-0", meta.text)} />
                    ) : (
                      <span
                        className={cn(
                          "size-1.5 shrink-0 rounded-full",
                          active ? "animate-pulse bg-primary" : "bg-foreground/15"
                        )}
                      />
                    )}
                    <span className="truncate">{stage.label}</span>
                    <span className="ml-auto text-[10.5px] tabular-nums text-muted-foreground">
                      {checks.find((check) => check.id === stage.id)?.ms
                        ? `${checks.find((check) => check.id === stage.id)?.ms} ms`
                        : ""}
                    </span>
                    <span className="sr-only">{index + 1}</span>
                  </div>
                )
              })}
            </aside>

            <div ref={bodyRef} className="scrollbar-overlay relative min-h-0 flex-1 overflow-y-auto p-5">
              {!hasContent ? (
                <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
                  <div className="flex size-12 items-center justify-center rounded-full bg-foreground/[0.05] text-muted-foreground">
                    <Pulse className="size-6" />
                  </div>
                  <div className="text-[14px] font-medium">给这台 IMAP 服务器做一次体检</div>
                  <p className="max-w-md text-[12.5px] leading-relaxed text-muted-foreground">
                    会依次检查 DNS、TCP、TLS 证书、登录、能力清单、文件夹、NOOP 延迟、FETCH
                    与传输速度、并发会话上限等。
                  </p>
                  <button
                    type="button"
                    onClick={start}
                    disabled={!accountId || accounts.length === 0}
                    className="mt-1 flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 text-[12.5px] font-medium text-primary-foreground transition-opacity hover:opacity-90"
                  >
                    <Pulse className="size-3.5" /> 开始诊断
                  </button>
                </div>
              ) : (
                <div className="space-y-3 pb-4">
                  <div className="flex flex-wrap items-center gap-2">
                    {(["ok", "warn", "fail", "skip"] as DiagnosticStatus[]).map((status) => {
                      const meta = STATUS_META[status]
                      return (
                        <div
                          key={status}
                          className="flex items-center gap-2 rounded-lg bg-foreground/[0.04] px-3 py-1.5"
                        >
                          <span className={cn("size-1.5 rounded-full", meta.dot)} />
                          <span className="text-[11px] text-muted-foreground">{meta.label}</span>
                          <span className="text-[13px] font-semibold tabular-nums">{summary[status]}</span>
                        </div>
                      )
                    })}
                    <span className="ml-auto text-[11.5px] tabular-nums text-muted-foreground">
                      {running ? `进行中 · ${(elapsed / 1000).toFixed(1)} s` : duration ? `总耗时 ${duration} ms` : ""}
                    </span>
                  </div>

                  {error ? (
            <div className="flex items-start gap-2 rounded-lg bg-destructive/[0.08] px-3 py-2 text-[12px] text-destructive">
                      <WarningCircle className="mt-0.5 size-3.5 shrink-0" />
                      <span className="break-words">{error}</span>
                    </div>
                  ) : null}

                  {groups.map(([group, list]) => (
                    <section
                      key={group}
                      className="overflow-hidden rounded-xl border border-table-line"
                    >
                      <div className="flex items-center justify-between bg-foreground/[0.03] px-4 py-2">
                        <span className="text-[12px] font-semibold">{group}</span>
                        <span className="text-[10.5px] tabular-nums text-muted-foreground">
                          {list.length} 项
                        </span>
                      </div>
                      <div className="divide-y divide-foreground/[0.06]">
                        {list.map((check) => (
                          <CheckRow key={check.id} check={check} />
                        ))}
                      </div>
                    </section>
                  ))}

                  {report ? (
                    <ReportExtras report={report} />
                  ) : null}
                </div>
              )}
              <OverlayScrollbar target={bodyRef} />
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

function CheckRow({ check }: { check: DiagnosticCheck }) {
  const [open, setOpen] = useState(check.status === "fail")
  const meta = STATUS_META[check.status]
  const Icon = meta.icon
  const hasDetails = (check.details?.length ?? 0) > 0
  return (
    <div>
      <button
        type="button"
        onClick={() => hasDetails && setOpen((current) => !current)}
        className={cn(
          "flex w-full items-start gap-2.5 px-4 py-2.5 text-left transition-colors",
          hasDetails && "hover:bg-row-hover"
        )}
      >
        <Icon className={cn("mt-0.5 size-3.5 shrink-0", meta.text)} />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2">
            <span className="text-[12.5px]">{check.label}</span>
            {check.ms !== undefined ? (
              <span className="text-[10.5px] tabular-nums text-muted-foreground">{check.ms} ms</span>
            ) : null}
            {hasDetails ? (
              <span className="ml-auto text-[10px] text-muted-foreground">{open ? "收起" : "详情"}</span>
            ) : null}
          </div>
          <div className={cn("mt-0.5 break-words text-[11.5px]", check.status === "fail" ? "text-destructive" : "text-muted-foreground")}>
            {check.summary}
          </div>
        </div>
      </button>
      {open && hasDetails ? (
        <div className="grid grid-cols-[150px_1fr] gap-x-4 gap-y-1 px-4 pb-3 pl-10 text-[11.5px]">
          {check.details?.map((item, index) => (
            <FragmentRow key={`${item.label}-${index}`} label={item.label} value={item.value} />
          ))}
        </div>
      ) : null}
    </div>
  )
}

function FragmentRow({ label, value }: { label: string; value: string }) {
  return (
    <>
      <span className="truncate text-muted-foreground" title={label}>
        {label}
      </span>
      <span className="break-all font-mono text-[11px]">{value}</span>
    </>
  )
}

function ReportExtras({ report }: { report: DiagnosticReport }) {
  const maxLatency = report.latency ? Math.max(...report.latency.samples, 1) : 1
  const supported = report.features.filter((item) => item.supported)
  const unsupported = report.features.filter((item) => !item.supported)
  return (
    <>
      {report.latency ? (
        <section className="overflow-hidden rounded-xl border border-table-line">
          <div className="flex items-center justify-between bg-foreground/[0.03] px-4 py-2">
            <span className="text-[12px] font-semibold">NOOP 延迟分布</span>
            <span className="text-[10.5px] tabular-nums text-muted-foreground">
              平均 {report.latency.avg ?? "—"} ms · 抖动 {report.latency.jitter ?? "—"} ms
            </span>
          </div>
          <div className="px-4 py-4">
            <div className="flex h-16 items-end gap-1">
              {report.latency.samples.map((sample, index) => (
                <div
                  key={index}
                  title={`${sample} ms`}
                  className="w-4 rounded-t bg-primary/70 transition-colors hover:bg-primary"
                  style={{ height: `${Math.max(6, (sample / maxLatency) * 100)}%` }}
                />
              ))}
              {report.latency.failures > 0
                ? Array.from({ length: report.latency.failures }).map((_, index) => (
                    <div key={`fail-${index}`} className="w-4 rounded-t bg-destructive/50" style={{ height: "100%" }} title="失败" />
                  ))
                : null}
            </div>
            <div className="mt-2 flex justify-between text-[10.5px] tabular-nums text-muted-foreground">
              <span>min {report.latency.min ?? "—"} ms</span>
              <span>max {report.latency.max ?? "—"} ms</span>
              <span>失败 {report.latency.failures}</span>
            </div>
          </div>
        </section>
      ) : null}

      {report.throughput ? (
        <section className="overflow-hidden rounded-xl border border-table-line">
          <div className="bg-foreground/[0.03] px-4 py-2 text-[12px] font-semibold">传输速度</div>
          <div className="flex items-end gap-6 px-4 py-4">
            <div>
              <div className="text-[22px] font-semibold tabular-nums leading-7">
                {(report.throughput.bytesPerSecond / 1024).toFixed(1)}
                <span className="ml-1 text-[12px] font-normal text-muted-foreground">KB/s</span>
              </div>
              <div className="mt-0.5 text-[10.5px] text-muted-foreground">
                {report.throughput.bytes} bytes / {report.throughput.ms} ms · part {report.throughput.part}
              </div>
            </div>
            <div className="text-[11px] text-muted-foreground">
              {report.throughput.filename ? <div className="truncate">文件：{report.throughput.filename}</div> : null}
              <div>诊断只取前 512 KB，不代表大附件全程速度</div>
            </div>
          </div>
        </section>
      ) : null}

      <section className="overflow-hidden rounded-xl border border-table-line">
        <div className="flex items-center justify-between bg-foreground/[0.03] px-4 py-2">
          <span className="text-[12px] font-semibold">能力清单</span>
          <span className="text-[10.5px] text-muted-foreground">{report.capabilities.length} 项</span>
        </div>
        <div className="flex flex-wrap gap-1 px-4 py-3">
          {report.capabilities.map((capability) => (
            <span
              key={capability}
              className="rounded bg-foreground/[0.06] px-1.5 py-0.5 font-mono text-[10.5px] text-foreground"
            >
              {capability}
            </span>
          ))}
        </div>
      </section>

      <section className="overflow-hidden rounded-xl border border-table-line">
        <div className="flex items-center justify-between bg-foreground/[0.03] px-4 py-2">
          <span className="text-[12px] font-semibold">特性支持</span>
          <span className="text-[10.5px] text-muted-foreground">
            支持 {supported.length} / {report.features.length}
          </span>
        </div>
        <div className="grid grid-cols-2 gap-x-6 gap-y-1.5 px-4 py-3">
          {[...supported, ...unsupported].map((feature) => (
            <div key={feature.id} className="flex items-center gap-1.5 text-[11.5px]">
              {feature.supported ? (
                <CheckCircle className="size-3.5 shrink-0 text-success" />
              ) : (
                <MinusCircle className="size-3.5 shrink-0 text-muted-foreground/60" />
              )}
              <span className={cn("truncate", !feature.supported && "text-muted-foreground")}>
                {feature.label}
              </span>
              {feature.value ? (
                <span className="ml-auto shrink-0 text-[10px] tabular-nums text-muted-foreground">
                  {feature.value}
                </span>
              ) : null}
            </div>
          ))}
        </div>
      </section>

      <section className="overflow-hidden rounded-xl border border-table-line">
        <div className="flex items-center gap-2 bg-foreground/[0.03] px-4 py-2">
          <Info className="size-3.5 text-muted-foreground" />
          <span className="text-[12px] font-semibold">诊断日志</span>
          {report.canceled ? (
            <span className="rounded bg-warning/10 px-1.5 py-0.5 text-[10px] text-warning">已取消</span>
          ) : null}
        </div>
        <div className="space-y-1 px-4 py-3 text-[10.5px] text-muted-foreground">
          <div className="break-all font-mono">{report.logPath}</div>
          <div className="break-all font-mono">{report.jsonPath}</div>
        </div>
      </section>
    </>
  )
}
