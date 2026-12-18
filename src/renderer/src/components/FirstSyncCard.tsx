import { FolderOpen, Pause, Play, WarningCircle } from "@phosphor-icons/react"
import type { FirstSyncPhase } from "@shared/types"
import { Button } from "@/components/ui/button"
import { Progress } from "@/components/ui/progress"
import { Spinner } from "@/components/ui/spinner"
import type { FirstSyncProgress } from "@/hooks/use-sync-feed"
import { cn } from "@/lib/utils"

const PHASE_LABEL: Record<FirstSyncPhase, string> = {
  connecting: "正在连接",
  discovering: "正在发现文件夹",
  inbox: "正在下载收件箱",
  folders: "正在下载其他文件夹",
  backfill: "补全历史",
  ready: "已完成",
  error: "同步失败"
}

/** 阶段 → 进度条百分比（真实计数之外的阶段给区间值，不做假精确）。 */
const PHASE_PERCENT: Record<FirstSyncPhase, number> = {
  connecting: 3,
  discovering: 8,
  inbox: 15,
  folders: 15,
  backfill: 88,
  ready: 100,
  error: 15
}

/**
 * 首次同步卡片：停在列表顶部一行，说明「现在在哪一步、还剩几个文件夹、已经落库多少」。
 * 数字全部来自持久化的 first_sync 与本地库，完成后由事件收起。
 */
export function FirstSyncCard({
  progress,
  onOpenSync,
  onPause,
  onResume,
  onRetry,
  onEditAccount
}: {
  progress: FirstSyncProgress
  onOpenSync: () => void
  onPause: () => void
  onResume: () => void
  onRetry: () => void
  onEditAccount: () => void
}) {
  const paused = Boolean(progress.paused)
  const failed = !paused && (progress.phase === "error" || Boolean(progress.error))
  const folderProgress =
    progress.phase === "folders" && progress.foldersTotal > 0
      ? (progress.foldersDone / progress.foldersTotal) * 70
      : 0
  const backfillRatio =
    progress.phase === "backfill" &&
    progress.backfillTotal &&
    progress.backfillTotal > 0
      ? (progress.backfillDone ?? 0) / progress.backfillTotal
      : null
  const percent =
    progress.phase === "folders"
      ? Math.min(95, 15 + folderProgress)
      : backfillRatio !== null
        ? Math.min(99, 88 + backfillRatio * 11)
        : PHASE_PERCENT[progress.phase]
  const title = failed ? "首次同步遇到问题" : paused ? "已暂停" : PHASE_LABEL[progress.phase]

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
          {Math.round(percent)}%
        </span>
      </div>

      <Progress
        value={percent}
        aria-label="首次同步进度"
        className={cn(
          "mt-2 [&_[data-slot=progress-track]]:h-1 [&_[data-slot=progress-track]]:bg-primary/15 [&_[data-slot=progress-track]]:shadow-none",
          failed
            ? "[&_[data-slot=progress-indicator]]:bg-destructive"
            : paused
              ? "[&_[data-slot=progress-indicator]]:bg-muted-foreground"
              : "[&_[data-slot=progress-indicator]]:bg-primary"
        )}
      />

      <div className="mt-1.5 flex items-center gap-2 text-mac-caption text-mac-label-secondary">
        <span className="min-w-0 flex-1 truncate">
          {failed
            ? progress.error ?? "同步中断，稍后会自动重试"
            : paused
              ? "已暂停，继续后从当前进度接着同步"
              : progress.folder
                ? `当前：${progress.folder}`
                : "已落库 " + progress.messagesFetched + " 封"}
        </span>
        {!paused && !failed && progress.messagesFetched > 0 && progress.folder ? (
          <span className="shrink-0 tabular-nums">已落库 {progress.messagesFetched} 封</span>
        ) : null}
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
