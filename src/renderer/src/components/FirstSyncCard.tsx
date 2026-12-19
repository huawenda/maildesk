import { FolderOpen, Pause, Play, WarningCircle } from "@phosphor-icons/react"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import type { FirstSyncProgress } from "@/hooks/use-sync-feed"
import { useDevFirstSyncOverride } from "@/lib/dev-first-sync"
import {
  FIRST_SYNC_PHASE_LABEL,
  firstSyncSteps,
  firstSyncStepNumber,
  type FirstSyncView
} from "@/lib/first-sync"
import { cn } from "@/lib/utils"

/**
 * 首次同步卡片：停在列表顶部一行，用离散六步条显示「第几步 + 当前阶段 + 当前动作」。
 * 完整阶段清单在同步状态页；这里保持精简，完成后由事件收起。
 */
export function FirstSyncCard({
  progress,
  bodies,
  onOpenSync,
  onPause,
  onResume,
  onRetry,
  onEditAccount
}: {
  progress: FirstSyncProgress
  bodies?: { done: number; total: number } | null
  onOpenSync: () => void
  onPause: () => void
  onResume: () => void
  onRetry: () => void
  onEditAccount: () => void
}) {
  const preview = import.meta.env.DEV ? useDevFirstSyncOverride() : null
  const view: FirstSyncView = preview ?? progress
  const activeBodies = preview ? preview.bodies : bodies ?? null
  const paused = Boolean(view.paused)
  const failed = !paused && (view.phase === "error" || Boolean(view.error))
  const steps = firstSyncSteps(view)
  const stepNumber = firstSyncStepNumber(view)
  const title = failed ? "遇到问题" : paused ? "已暂停" : FIRST_SYNC_PHASE_LABEL[view.phase]
  const action = failed
    ? view.error ?? "同步中断，稍后会自动重试"
    : paused
      ? "已暂停，继续后从当前进度接着同步"
      : view.phase === "backfill"
        ? activeBodies
          ? `正在下载正文 ${Math.min(activeBodies.done, activeBodies.total)} / ${activeBodies.total} 封`
          : view.backfillTotal && view.backfillTotal > 0
            ? `正在补全历史 ${Math.min(view.backfillDone ?? 0, view.backfillTotal)} / ${view.backfillTotal} 封`
            : "正在补全历史"
        : progress.folder && !preview
          ? `当前：${progress.folder}`
          : `已落库 ${view.messagesFetched} 封`

  return (
    <div
      role="status"
      aria-live="polite"
      className="mb-2 rounded-lg border border-table-line bg-card px-3 py-2.5"
    >
      <div className="flex items-center gap-2 text-mac-subheadline">
        {failed ? (
          <WarningCircle className="size-4 shrink-0 text-destructive" />
        ) : paused ? (
          <Pause className="size-4 shrink-0 text-mac-label-secondary" />
        ) : (
          <Spinner className="size-4 shrink-0 text-mac-accent" />
        )}
        <span className={cn("font-medium", failed ? "text-destructive" : "text-foreground")}>
          首次同步 · {title}
        </span>
        <span className="ml-auto shrink-0 tabular-nums text-mac-caption text-mac-label-secondary">
          第 {stepNumber} / {steps.length} 步
        </span>
      </div>

      <ol className="mt-2 flex items-center gap-1" aria-label="首次同步步骤">
        {steps.map((step) => (
          <li key={step.id} className="min-w-0 flex-1" title={step.label}>
            <span
              className={cn(
                "block h-1 rounded-full transition-colors",
                step.state === "done"
                  ? "bg-success/70"
                  : step.state === "active"
                    ? paused
                      ? "bg-muted-foreground/60"
                      : "bg-primary"
                    : step.state === "error"
                      ? "bg-destructive"
                      : "bg-foreground/10"
              )}
              aria-hidden
            />
            <span className="sr-only">{step.label}</span>
          </li>
        ))}
      </ol>

      <div className="mt-1.5 flex items-center gap-2 text-mac-caption text-mac-label-secondary">
        <span className="min-w-0 flex-1 truncate">{action}</span>
        {paused ? (
          <Button type="button" variant="outline" className="h-6 shrink-0 px-2" onClick={onResume}>
            <Play className="size-3.5" />
            继续
          </Button>
        ) : failed ? (
          <>
            <Button type="button" variant="outline" className="h-6 shrink-0 px-2" onClick={onEditAccount}>
              修改账户
            </Button>
            <Button type="button" variant="outline" className="h-6 shrink-0 px-2" onClick={onRetry}>
              重试
            </Button>
          </>
        ) : (
          <Button type="button" variant="outline" className="h-6 shrink-0 px-2" onClick={onPause}>
            <Pause className="size-3.5" />
            暂停
          </Button>
        )}
        <Button type="button" variant="outline" className="h-6 shrink-0 px-2" onClick={onOpenSync}>
          <FolderOpen className="size-3.5" />
          查看详情
        </Button>
      </div>
    </div>
  )
}
