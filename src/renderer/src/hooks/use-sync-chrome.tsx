import { useMemo } from "react"
import type { FirstSyncProgress } from "@/hooks/use-sync-feed"
import { FirstSyncCard } from "@/components/FirstSyncCard"
import { SyncStatusLabel } from "@/components/SyncStatusLabel"
import { useDevFirstSyncOverride } from "@/lib/dev-first-sync"
import { mail } from "@/lib/ipc"
import { reportError } from "@/lib/report-error"

export interface SyncChromeInput {
  hasAccounts: boolean
  syncState: Parameters<typeof SyncStatusLabel>[0]["state"]
  syncError: string | undefined
  syncStartedAt: number | null
  syncProgress: { folder: string; fetched: number; total: number } | null
  bodyProgress: { done: number; total: number } | null
  backfill: { done: number; total: number } | null
  lastSyncAt: number | undefined
  folderLabelOfPath: (path: string) => string
  firstSyncProgress: FirstSyncProgress | null
  activeAccountId: string | null
  openSync: () => void
  openEditAccount: (id: string) => void
}

/**
 * 同步状态文案与首次同步卡片（memo 元素）：放在这里让 App 只传状态不重复拼 JSX，
 * 并保持 useMemo 引用稳定，避免拖累 MessageList(React.memo) 重渲染。
 */
export function useSyncChrome(input: SyncChromeInput) {
  const {
    hasAccounts,
    syncState,
    syncError,
    syncStartedAt,
    syncProgress,
    bodyProgress,
    backfill,
    lastSyncAt,
    folderLabelOfPath,
    firstSyncProgress,
    activeAccountId,
    openSync,
    openEditAccount
  } = input

  const syncLabel = useMemo(
    () => (
      <SyncStatusLabel
        live={hasAccounts}
        state={syncState}
        error={syncError}
        startedAt={syncStartedAt}
        progress={syncProgress}
        bodies={bodyProgress}
        backfill={backfill}
        lastSyncAt={lastSyncAt}
        folderLabelOf={folderLabelOfPath}
      />
    ),
    [hasAccounts, syncState, syncError, syncStartedAt, syncProgress, bodyProgress, backfill, lastSyncAt, folderLabelOfPath]
  )

  const devPreview = import.meta.env.DEV ? useDevFirstSyncOverride() : null
  const cardProgress: FirstSyncProgress | null =
    firstSyncProgress ??
    (devPreview
      ? {
          phase: devPreview.phase,
          foldersTotal: devPreview.foldersTotal,
          foldersDone: devPreview.foldersDone,
          messagesFetched: devPreview.messagesFetched,
          backfillDone: devPreview.backfillDone,
          backfillTotal: devPreview.backfillTotal,
          ...(devPreview.error ? { error: devPreview.error } : {}),
          ...(devPreview.paused ? { paused: true } : {})
        }
      : null)

  const firstSyncBanner = useMemo(
    () =>
      hasAccounts && cardProgress ? (
        <FirstSyncCard
          progress={cardProgress}
          bodies={bodyProgress}
          onOpenSync={openSync}
          onPause={() => {
            if (activeAccountId)
              void mail.sync
                .pauseFirstSync(activeAccountId)
                .catch((error) => reportError("暂停首次同步失败", error, { quiet: true }))
          }}
          onResume={() => {
            if (activeAccountId)
              void mail.sync
                .resumeFirstSync(activeAccountId)
                .catch((error) => reportError("恢复首次同步失败", error, { quiet: true }))
          }}
          onRetry={() => {
            if (activeAccountId)
              void mail.sync
                .reconnect(activeAccountId)
                .catch((error) => reportError("重连失败", error, { quiet: true }))
          }}
          onEditAccount={() => {
            if (activeAccountId) openEditAccount(activeAccountId)
          }}
        />
      ) : null,
    [hasAccounts, cardProgress, bodyProgress, activeAccountId, openSync, openEditAccount]
  )

  return { syncLabel, firstSyncBanner }
}
