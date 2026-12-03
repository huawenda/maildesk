import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Archive, CircleNotch } from "@phosphor-icons/react"
import type { ArchivePreview, ArchiveRule } from "@shared/types"
import { ARCHIVE_DEFAULTS } from "@shared/types"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { useFocusTrap } from "@/hooks/use-focus-trap"
import { Switch } from "@/components/ui/switch"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { formatSize } from "@/lib/format"
import { describeIpcError, mail } from "@/lib/ipc"

const MONTH_OPTIONS = [1, 3, 6, 12]

const formatTime = (at: number | null) => {
  if (!at) return "还没有运行过"
  const date = new Date(at)
  const pad = (value: number) => String(value).padStart(2, "0")
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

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
  const [confirming, setConfirming] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  /** 规则有未保存修改：关闭时自动保存，避免「开了自动存档但其实没生效」 */
  const [dirty, setDirty] = useState(false)
  const confirmRef = useRef<HTMLDivElement>(null)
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

  const runNow = async () => {
    if (!accountId) return
    setRunning(true)
    setNote(null)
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
        result.archived > 0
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
      setRunning(false)
    }
  }

  const candidateCount = preview?.total ?? 0

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !running) {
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
        blockOutsideClose={running || confirming}
        onEscapeKeyDown={(event) => {
          if (running || confirming) event.preventDefault()
        }}
      >
        <div className="flex h-12 shrink-0 flex-col justify-center border-b border-table-line px-4 pr-10">
          <DialogTitle>自动存档</DialogTitle>
          <span className="mt-1 truncate text-[11px] text-muted-foreground">{accountEmail ?? ""}</span>
        </div>

        <div className="relative flex min-h-0 flex-1 flex-col">
          <div className="scrollbar-overlay flex-1 space-y-4 overflow-y-auto px-4 py-4 text-[12.5px]">
            <div className="flex items-center justify-between gap-2.5">
              <span className="min-w-0">
                <span className="font-medium">启用自动存档</span>
                <span className="mt-0.5 block text-[11.5px] leading-relaxed text-muted-foreground">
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
                type="single"
                value={String(rule.months)}
                onValueChange={(value) => value && changeMonths(Number(value))}
                aria-label="归档早于"
                size="sm"
                className="gap-0.5 rounded-md bg-foreground/[0.05] p-0.5"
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
                type="single"
                value={rule.scope}
                onValueChange={(value) => value && changeScope(value as "inbox" | "all")}
                aria-label="归档范围"
                size="sm"
                className="gap-0.5 rounded-md bg-foreground/[0.05] p-0.5"
              >
                <ToggleGroupItem value="inbox">仅收件箱</ToggleGroupItem>
                <ToggleGroupItem value="all">收件箱 + 自建文件夹</ToggleGroupItem>
              </ToggleGroup>
            </div>

            <div className="rounded-lg border border-table-line bg-foreground/[0.02] px-3 py-2.5">
              <div className="flex items-center gap-1.5 text-[12px] font-medium">
                <Archive className="size-3.5 text-muted-foreground" />
                当前规则命中
                {loading ? <CircleNotch className="ml-1 size-3 animate-spin text-muted-foreground" /> : null}
              </div>
              {preview ? (
                <div className="mt-1.5 space-y-0.5 text-[11.5px] leading-relaxed text-muted-foreground">
                  <div>
                    可归档 <span className="font-medium text-foreground">{preview.total}</span> 封，整封约{" "}
                    {formatSize(preview.bytes)}
                  </div>
                  <div>
                    {preview.pendingAttachments > 0
                      ? `其中 ${preview.pendingAttachments} 个附件还没下载（约 ${formatSize(preview.pendingAttachmentBytes)}），归档时会先补齐`
                      : "附件都已在本机缓存"}
                  </div>
                  {preview.total > rule.batchSize ? (
                    <div>每轮最多处理 {rule.batchSize} 封，剩余的下一轮继续</div>
                  ) : null}
                </div>
              ) : (
                <div className="mt-1.5 text-[11.5px] text-muted-foreground">正在统计…</div>
              )}
            </div>

            <div className="text-[11.5px] leading-relaxed text-muted-foreground">
              上次运行：{formatTime(rule.lastResult?.at ?? rule.lastRunAt)}
              {rule.lastResult
                ? ` · 归档 ${rule.lastResult.archived} 封` +
                  (rule.lastResult.skipped > 0 ? ` · 跳过 ${rule.lastResult.skipped} 封` : "") +
                  (rule.lastResult.failed > 0 ? ` · 失败 ${rule.lastResult.failed} 封` : "")
                : ""}
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-table-line px-4 py-3">
            <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">{note ?? ""}</span>
            <button
              type="button"
              disabled={running || loading || candidateCount === 0}
              onClick={() => setConfirming(true)}
              className="flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-border px-3 text-[12.5px] font-medium transition-colors hover:bg-accent disabled:opacity-40"
            >
              {running ? <CircleNotch className="size-3.5 animate-spin" /> : null}
              立即归档
            </button>
            <button
              type="button"
              onClick={() => void save()}
              disabled={saving || running}
              className="flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-[12.5px] font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-40"
            >
              {saving ? <CircleNotch className="size-3.5 animate-spin" /> : null}
              保存
            </button>
          </div>

          {confirming ? (
            <div ref={confirmRef} role="alertdialog" aria-modal="true" aria-label="开始归档" className="absolute inset-0 z-10 flex flex-col bg-popover">
              <div className="flex h-12 shrink-0 items-center border-b border-table-line px-4">
                <DialogTitle>开始归档</DialogTitle>
              </div>
              <div className="flex-1 px-4 py-4">
                <DialogDescription className="text-[12.5px] leading-relaxed">
                  将归档 {Math.min(candidateCount, rule.batchSize)} 封邮件：先下载到本机，然后
                  <span className="font-medium text-foreground">永久删除服务器副本</span>
                  （不可恢复），并移到 MailDesk / 收件箱。归档后这些邮件只在当前电脑可读。
                </DialogDescription>
              </div>
              <div className="flex shrink-0 items-center justify-end gap-2 border-t border-table-line px-4 py-3">
                <button
                  type="button"
                  disabled={running}
                  onClick={() => setConfirming(false)}
                  className="h-8 rounded-lg px-3 text-[12.5px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={running}
                  onClick={() => void runNow()}
                  className="flex h-8 items-center gap-1.5 rounded-lg bg-destructive px-3.5 text-[12.5px] font-medium text-destructive-foreground transition-opacity hover:opacity-90 disabled:opacity-40"
                >
                  {running ? <CircleNotch className="size-3.5 animate-spin" /> : null}
                  开始归档
                </button>
              </div>
            </div>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  )
}
