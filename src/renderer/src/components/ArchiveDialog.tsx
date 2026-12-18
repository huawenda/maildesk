import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Archive } from "@phosphor-icons/react"
import type { ArchivePreview, ArchiveProgress, ArchiveRule } from "@shared/types"
import { ARCHIVE_DEFAULTS } from "@shared/types"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Progress } from "@/components/ui/progress"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Spinner } from "@/components/ui/spinner"
import { useFocusTrap } from "@/hooks/use-focus-trap"
import { Switch } from "@/components/ui/switch"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { formatDateTime, formatSize } from "@/lib/format"
import { describeIpcError, mail } from "@/lib/ipc"

const MONTH_OPTIONS = [1, 3, 6, 12]

/**
 * 自动存档（本地归档）：按年龄把旧邮件先缓存到本机（正文 + 全部附件），
 * 再删除服务器副本，用来省公司邮箱配额。
 * 默认关闭；启用后每 6 小时检查一次，也可以在这里立即执行一轮。
 */
export function ArchiveDialog({
  open,
  accountId,
  accountEmail,
  onClose,
  onArchived
}: {
  open: boolean
  accountId: string | null
  accountEmail?: string | null
  onClose: () => void
  /** 归档成功一封信后通知 App 刷新列表与角标 */
  onArchived: () => void
}) {
  const [rule, setRule] = useState<ArchiveRule>({ ...ARCHIVE_DEFAULTS })
  const [preview, setPreview] = useState<ArchivePreview | null>(null)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [running, setRunning] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [progress, setProgress] = useState<ArchiveProgress | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  /** 规则有未保存修改：关闭时自动保存，避免「开了自动存档但其实没生效」 */
  const [dirty, setDirty] = useState(false)
  const confirmRef = useRef<HTMLDivElement>(null)
  /** 当前这一轮是不是本弹窗实例发起的：区分本实例 runNow 与后台续跑，避免重复刷新/提示 */
  const localRunRef = useRef(false)
  useFocusTrap(confirmRef, confirming, () => {
    if (!running) setConfirming(false)
  })

  const draft = useMemo(
    () => ({ enabled: rule.enabled, months: rule.months, scope: rule.scope, batchSize: rule.batchSize }),
    [rule]
  )

  const loadPreview = useCallback(
    async (id: string, months: number, scope: "inbox" | "all") => {
      setLoading(true)
      try {
        setPreview(await mail.archive.preview(id, { enabled: false, months, scope, batchSize: 100 }))
      } catch (error) {
        setNote("预览失败 · " + describeIpcError(error))
      } finally {
        setLoading(false)
      }
    },
    []
  )

  useEffect(() => {
    if (!open || !accountId) return
    let cancelled = false
    setNote(null)
    setConfirming(false)
    setPreview(null)
    setDirty(false)
    setProgress(null)
    setStopping(false)
    mail.archive
      .rule(accountId)
      .then((next) => {
        if (cancelled) return
        setRule(next)
        void loadPreview(accountId, next.months, next.scope)
      })
      .catch((error) => {
        if (!cancelled) setNote("读取规则失败 · " + describeIpcError(error))
      })
    return () => {
      cancelled = true
    }
  }, [open, accountId, loadPreview])

  const changeMonths = (months: number) => {
    setRule((current) => ({ ...current, months }))
    setDirty(true)
    if (accountId) void loadPreview(accountId, months, rule.scope)
  }

  const changeScope = (scope: "inbox" | "all") => {
    setRule((current) => ({ ...current, scope }))
    setDirty(true)
    if (accountId) void loadPreview(accountId, rule.months, scope)
  }

  const save = async () => {
    if (!accountId) return
    setSaving(true)
    setNote(null)
    try {
      const next = await mail.archive.saveRule(accountId, draft)
      setRule(next)
      setDirty(false)
      setNote(next.enabled ? "已保存：每 6 小时自动运行一次" : "已保存：自动存档已关闭")
    } catch (error) {
      setNote("保存失败 · " + describeIpcError(error))
    } finally {
      setSaving(false)
    }
  }

  useEffect(() => {
    if (!open || !accountId) return
    return mail.archive.onProgress((next) => {
      if (next.accountId === accountId) setProgress(next)
    })
  }, [open, accountId])

  // 弹窗关掉时归档仍在后台跑：重开时从主进程恢复「运行中 + 当前进度」，
  // 并在后台结束时刷新规则与命中预览（进度事件在后台结束那一刻不会再补一帧）
  useEffect(() => {
    if (!open || !accountId) return
    let cancelled = false
    let wasRunning = false
    const sync = () => {
      mail.archive
        .state(accountId)
        .then((state) => {
          if (cancelled) return
          if (state.running) {
            wasRunning = true
            setRunning(true)
            setConfirming(true)
            if (state.progress) setProgress(state.progress)
            return
          }
          if (wasRunning && !localRunRef.current) {
            wasRunning = false
            setRunning(false)
            setStopping(false)
            setConfirming(false)
            setProgress(null)
            setNote("后台归档已结束")
            void mail.archive
              .rule(accountId)
              .then((next) => {
                if (cancelled) return
                setRule(next)
                setDirty(false)
                void loadPreview(accountId, next.months, next.scope)
              })
              .catch(() => undefined)
          } else {
            wasRunning = false
          }
        })
        .catch(() => undefined)
    }
    void sync()
    const timer = window.setInterval(sync, 1000)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [open, accountId, loadPreview])

  const runNow = async () => {
    if (!accountId) return
    localRunRef.current = true
    setRunning(true)
    setStopping(false)
    setNote(null)
    setProgress({ accountId, done: 0, total: Math.min(candidateCount, rule.batchSize), archived: 0, skipped: 0, failed: 0 })
    try {
      // 先保存当前草稿，保证「预览的规则」和「实际执行的规则」是同一份（2026-12-03）
      await mail.archive.saveRule(accountId, draft)
      setDirty(false)
      const result = await mail.archive.run(accountId)
      if (result.archived > 0) onArchived()
      await loadPreview(accountId, rule.months, rule.scope)
      try {
        setRule(await mail.archive.rule(accountId))
      } catch {
        /* 规则回读失败不影响结果提示 */
      }
      setConfirming(false)
      setNote(
        result.stopped
          ? `已停止 · 本轮已归档 ${result.archived} 封`
          : result.archived > 0
          ? `本轮归档 ${result.archived} 封` +
              (result.skipped > 0 ? `，跳过 ${result.skipped} 封（正文或附件未取全）` : "") +
              (result.failed > 0 ? `，失败 ${result.failed} 封` : "")
          : result.skipped > 0 || result.failed > 0
            ? `没有归档成功：跳过 ${result.skipped} 封，失败 ${result.failed} 封`
            : "没有符合条件的邮件"
      )
    } catch (error) {
      setNote("归档失败 · " + describeIpcError(error))
    } finally {
      localRunRef.current = false
      setRunning(false)
      setStopping(false)
    }
  }

  const stopNow = async () => {
    if (!accountId || stopping) return
    setStopping(true)
    try {
      await mail.archive.stop(accountId)
      setNote("将在当前邮件处理完后停止…")
    } catch {
      setStopping(false)
    }
  }

  const candidateCount = preview?.total ?? 0

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // 运行中允许关闭：归档在引擎里继续，关闭只收起对话框（2026-12-14）
        if (!next) {
          if (!dirty || !accountId) {
            onClose()
            return
          }
          // 有未保存修改：先落库再关闭，避免「以为开了自动存档，其实没保存」
          void mail.archive
            .saveRule(accountId, draft)
            .then(() => onClose())
            .catch((error) => setNote("保存失败 · " + describeIpcError(error)))
        }
      }}
    >
      <DialogContent
        className="w-[min(560px,calc(100vw-48px))]"
        showCloseButton
        blockOutsideClose={confirming && !running}
        onEscapeKeyDown={(event) => {
          if (confirming && !running) event.preventDefault()
        }}
      >
        <div className="flex h-12 shrink-0 flex-col justify-center border-b border-table-line px-4 pr-10">
          <DialogTitle>自动存档</DialogTitle>
          <span className="mt-1 truncate text-mac-caption text-mac-label-secondary">{accountEmail ?? ""}</span>
        </div>

        <div className="relative flex min-h-0 flex-1 flex-col">
          <ScrollArea
            className="max-h-[calc(86vh-112px)] min-h-0 flex-1"
            viewportClassName="space-y-4 px-4 py-4 text-mac-callout"
          >
            <div className="flex items-center justify-between gap-2.5">
              <span className="min-w-0">
                <span className="font-medium text-mac-label">启用自动存档</span>
                <span className="mt-0.5 block text-mac-caption leading-relaxed text-mac-label-secondary">
                  每 6 小时检查一次
                </span>
              </span>
              <Switch
                label="启用自动存档"
                checked={rule.enabled}
                onChange={(enabled) => {
                  setRule((current) => ({ ...current, enabled }))
                  setDirty(true)
                }}
              />
            </div>

            <div className="flex items-center gap-2">
              <span className="shrink-0">归档早于</span>
              <ToggleGroup
                value={[String(rule.months)]}
                onValueChange={(value) => value[0] && changeMonths(Number(value[0]))}
                aria-label="归档早于"
                size="sm"
                className="gap-0.5 rounded-mac-control bg-mac-fill-quaternary p-0.5"
              >
                {MONTH_OPTIONS.map((months) => (
                  <ToggleGroupItem key={months} value={String(months)}>
                    {months} 个月
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </div>

            <div className="flex items-center gap-2">
              <span className="shrink-0">范围</span>
              <ToggleGroup
                value={[rule.scope]}
                onValueChange={(value) => value[0] && changeScope(value[0] as "inbox" | "all")}
                aria-label="归档范围"
                size="sm"
                className="gap-0.5 rounded-mac-control bg-mac-fill-quaternary p-0.5"
              >
                <ToggleGroupItem value="inbox">仅收件箱</ToggleGroupItem>
                <ToggleGroupItem value="all">全部</ToggleGroupItem>
              </ToggleGroup>
            </div>

            <div className="rounded-mac-control border border-mac-border bg-mac-fill-quinary px-3 py-2.5">
              <div className="flex items-center gap-1.5 text-mac-callout font-medium text-mac-label">
                <Archive className="size-3.5 text-mac-label-secondary" />
                当前规则命中
                {loading ? <Spinner className="ml-1 size-3 text-mac-label-secondary" /> : null}
              </div>
              {preview ? (
                <div className="mt-1.5 space-y-0.5 text-mac-caption leading-relaxed text-mac-label-secondary">
                  <div>
                    可归档 <span className="font-medium text-mac-label">{preview.total}</span> 封，整封约{" "}
                    {formatSize(preview.bytes)}
                  </div>
                  <div>
                    {preview.pendingAttachments > 0
                      ? `其中 ${preview.pendingAttachments} 个附件待下载（约 ${formatSize(preview.pendingAttachmentBytes)}）`
                      : "附件都已在本机缓存"}
                  </div>
                  {preview.total > rule.batchSize ? (
                    <div>每轮最多 {rule.batchSize} 封</div>
                  ) : null}
                </div>
              ) : (
                <div className="mt-1.5 text-mac-caption text-mac-label-secondary">正在统计…</div>
              )}
            </div>

            <div className="text-mac-caption leading-relaxed text-mac-label-secondary">
              上次运行：{rule.lastResult?.at ?? rule.lastRunAt ? formatDateTime((rule.lastResult?.at ?? rule.lastRunAt) as number) : "还没有运行过"}
              {rule.lastResult
                ? ` · 归档 ${rule.lastResult.archived} 封` +
                  (rule.lastResult.skipped > 0 ? ` · 跳过 ${rule.lastResult.skipped} 封` : "") +
                  (rule.lastResult.failed > 0 ? ` · 失败 ${rule.lastResult.failed} 封` : "")
                : ""}
            </div>
          </ScrollArea>

          <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-table-line bg-mac-fill-tertiary px-4 py-3">
            <span className="min-w-0 flex-1 truncate text-mac-caption text-mac-label-secondary">{note ?? ""}</span>
            <Button
              type="button"
              variant="outline"
              disabled={running || loading || candidateCount === 0}
              onClick={() => setConfirming(true)}
            >
              {running ? <Spinner className="size-3.5" /> : null}
              立即归档
            </Button>
            <Button type="button" onClick={() => void save()} disabled={saving || running}>
              {saving ? <Spinner className="size-3.5" /> : null}
              保存
            </Button>
          </div>

          {confirming ? (
            <div ref={confirmRef} role="alertdialog" aria-modal="true" aria-label="开始归档" className="absolute inset-0 z-10 flex flex-col bg-mac-window">
              <div className="flex-1 px-4 py-4">
                {running ? (
                  <div className="flex flex-col gap-2" aria-live="polite">
                    <div className="text-mac-callout font-medium text-mac-label">
                      正在归档 {progress?.done ?? 0} / {progress?.total ?? Math.min(candidateCount, rule.batchSize)} 封
                    </div>
                    <Progress
                      value={Math.round(
                        ((progress?.done ?? 0) / Math.max(1, progress?.total ?? candidateCount)) * 100
                      )}
                      aria-label="归档进度"
                      className="[&_[data-slot=progress-track]]:h-1 [&_[data-slot=progress-track]]:bg-primary/15 [&_[data-slot=progress-track]]:shadow-none [&_[data-slot=progress-indicator]]:bg-primary"
                    />
                    <div className="tabular-nums text-mac-caption text-mac-label-secondary">
                      已归档 {progress?.archived ?? 0} · 跳过 {progress?.skipped ?? 0} · 失败 {progress?.failed ?? 0}
                    </div>
                    {progress?.subject ? (
                      <div className="truncate text-mac-caption text-mac-label-secondary" title={progress.subject}>
                        当前：{progress.subject}
                      </div>
                    ) : null}
                    <div className="text-mac-caption leading-relaxed text-mac-label-secondary">
                      可关闭窗口，后台继续。
                    </div>
                  </div>
                ) : (
                  <DialogDescription className="text-mac-callout leading-relaxed">
                    将归档 {Math.min(candidateCount, rule.batchSize)} 封邮件：先下载到本机，然后
                    <span className="font-medium text-mac-label">永久删除服务器副本</span>
                    （不可恢复），并移到 MailDesk / 收件箱。归档后这些邮件只在当前电脑可读。
                  </DialogDescription>
                )}
              </div>
              <div className="flex shrink-0 items-center justify-end gap-2 border-t border-table-line bg-mac-fill-tertiary px-4 py-3">
                {running ? (
                  <Button type="button" variant="secondary" disabled={stopping} onClick={() => void stopNow()}>
                    {stopping ? "正在停止…" : "停止归档"}
                  </Button>
                ) : (
                  <Button type="button" variant="secondary" onClick={() => setConfirming(false)}>
                    取消
                  </Button>
                )}
                <Button
                  type="button"
                  variant="destructive"
                  disabled={running}
                  onClick={() => void runNow()}
                >
                  {running ? <Spinner className="size-3.5" /> : null}
                  {running ? "归档中…" : "开始归档"}
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  )
}
