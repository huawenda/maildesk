import { Check, Pause, WarningCircle } from "@phosphor-icons/react"
import { Progress } from "@/components/ui/progress"
import { Spinner } from "@/components/ui/spinner"
import {
  FIRST_SYNC_PHASE_LABEL,
  firstSyncSteps,
  firstSyncStepNumber,
  type FirstSyncView
} from "@/lib/first-sync"
import { cn } from "@/lib/utils"

const SMALL_BAR_CLASS =
  "[&_[data-slot=progress-track]]:h-1 [&_[data-slot=progress-track]]:rounded-full [&_[data-slot=progress-track]]:bg-primary/15 [&_[data-slot=progress-track]]:shadow-none [&_[data-slot=progress-indicator]]:rounded-full [&_[data-slot=progress-indicator]]:bg-primary"

function TaskBar({
  label,
  done,
  total,
  unit = "封"
}: {
  label: string
  done: number
  total: number
  unit?: string
}) {
  const value = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-2 text-mac-caption text-muted-foreground">
        <span className="min-w-0 truncate">{label}</span>
        <span className="shrink-0 tabular-nums">
          {done} / {total} {unit}
        </span>
      </div>
      <Progress value={value} aria-label={`${label}进度`} className={SMALL_BAR_CLASS} />
    </div>
  )
}

/**
 * 首次同步区块（阶段清单 + 当前阶段明细，2026-12-19 改版）：
 * 阶段清单回答「现在在哪一步」，明细只展开当前阶段对应的真实进度条。
 */
export function FirstSyncProgressBlock({
  view,
  folderProgress,
  folderLabelOf,
  bodies,
  missingBody = 0
}: {
  view: FirstSyncView
  folderProgress?: { folder: string; fetched: number; total: number } | null
  folderLabelOf?: (path: string) => string
  bodies?: { done: number; total: number } | null
  missingBody?: number
}) {
  const failed = Boolean(view.error) || view.phase === "error"
  const paused = !failed && Boolean(view.paused)
  const steps = firstSyncSteps(view)
  const stepNumber = firstSyncStepNumber(view)
  const activeStep = steps.find((step) => step.state === "active" || step.state === "error")

  const folderHead =
    folderProgress && folderProgress.total > 0
      ? {
          label: `文件夹头部 · ${folderLabelOf?.(folderProgress.folder) ?? folderProgress.folder}`,
          done: Math.min(folderProgress.fetched, folderProgress.total),
          total: folderProgress.total
        }
      : null

  const renderActiveDetail = () => {
    if (!activeStep || activeStep.id === "done" || activeStep.id === "connect" || activeStep.id === "discover") {
      return null
    }
    if (failed) {
      return (
        <div className="mt-1 text-mac-caption leading-relaxed text-destructive">
          {view.error ?? "首次同步失败，稍后会自动重试"}
        </div>
      )
    }
    if (activeStep.id === "inbox" || activeStep.id === "folders") {
      return (
        <div className="mt-1.5 flex flex-col gap-1.5">
          {folderHead ? (
            <TaskBar label={folderHead.label} done={folderHead.done} total={folderHead.total} />
          ) : (
            <span className="text-mac-caption text-muted-foreground">等待服务器返回文件夹进度…</span>
          )}
        </div>
      )
    }
    if (activeStep.id === "backfill") {
      return (
        <div className="mt-1.5 flex flex-col gap-2">
          {bodies ? (
            <TaskBar label="下载正文" done={Math.min(bodies.done, bodies.total)} total={bodies.total} />
          ) : missingBody > 0 ? (
            <div className="flex items-center justify-between text-mac-caption text-muted-foreground">
              <span>下载正文</span>
              <span className="tabular-nums">排队中 · 缺 {missingBody} 封</span>
            </div>
          ) : (
            <div className="flex items-center justify-between text-mac-caption text-muted-foreground">
              <span>下载正文</span>
              <span>本地正文已齐</span>
            </div>
          )}
          {view.backfillTotal && view.backfillTotal > 0 ? (
            <TaskBar
              label="补全历史"
              done={Math.min(view.backfillDone ?? 0, view.backfillTotal)}
              total={view.backfillTotal}
            />
          ) : (
            <div className="flex items-center justify-between text-mac-caption text-muted-foreground">
              <span>补全历史</span>
              <span>统计历史目标…</span>
            </div>
          )}
        </div>
      )
    }
    return null
  }

  return (
    <div className="mt-3 rounded-[10px] bg-card px-3.5 py-3 shadow-[0_1px_2px_rgb(0_0_0/0.06),0_0_0_0.5px_rgb(0_0_0/0.04)]">
      <div className="flex flex-wrap items-center gap-2 text-mac-subheadline">
        <span className={cn("font-semibold", failed ? "text-destructive" : "text-foreground")}>首次同步</span>
        <span
          className={cn(
            "ml-auto shrink-0 text-mac-caption",
            failed
              ? "text-destructive"
              : paused
                ? "text-muted-foreground"
                : "text-primary"
          )}
        >
          {paused ? "已暂停" : failed ? "失败" : FIRST_SYNC_PHASE_LABEL[view.phase]}
        </span>
        <span className="shrink-0 tabular-nums text-mac-caption text-muted-foreground">
          第 {stepNumber} / {steps.length} 步
        </span>
      </div>

      <ol className="mt-3 flex flex-col" aria-label="首次同步阶段">
        {steps.map((step, index) => {
          const active = step.state === "active" || step.state === "error"
          const last = index === steps.length - 1
          return (
            <li key={step.id} className="relative flex gap-2.5 pb-3 last:pb-0">
              {!last ? (
                <span
                  aria-hidden
                  className={cn(
                    "absolute left-[8.5px] top-[19px] bottom-0 w-px",
                    step.state === "done" ? "bg-success/45" : "bg-border"
                  )}
                />
              ) : null}
              <span
                className={cn(
                  "relative z-10 mt-[1px] flex size-[18px] shrink-0 items-center justify-center rounded-full border text-[10px] font-semibold leading-none tabular-nums",
                  step.state === "done"
                    ? "border-success/50 bg-success/10 text-success"
                    : step.state === "active"
                      ? paused
                        ? "border-muted-foreground/50 bg-muted text-muted-foreground"
                        : "border-primary bg-primary text-white"
                      : step.state === "error"
                        ? "border-destructive bg-destructive/10 text-destructive"
                        : "border-border bg-card text-muted-foreground"
                )}
              >
                {step.state === "done" ? (
                  <Check className="size-3" weight="bold" />
                ) : step.state === "error" ? (
                  <WarningCircle className="size-3" weight="fill" />
                ) : step.state === "active" && paused ? (
                  <Pause className="size-2.5" weight="fill" />
                ) : step.state === "active" && !paused ? (
                  <Spinner className="size-2.5 text-white" />
                ) : (
                  index + 1
                )}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5 text-mac-subheadline leading-5">
                  <span
                    className={cn(
                      step.state === "done"
                        ? "text-foreground"
                        : step.state === "active"
                          ? "font-medium text-primary"
                          : step.state === "error"
                            ? "font-medium text-destructive"
                            : "text-muted-foreground"
                    )}
                  >
                    {step.label}
                  </span>
                  {step.detail ? (
                    <span className="tabular-nums text-mac-caption text-muted-foreground">{step.detail}</span>
                  ) : null}
                </div>
                {active ? renderActiveDetail() : null}
              </div>
            </li>
          )
        })}
      </ol>
    </div>
  )
}
