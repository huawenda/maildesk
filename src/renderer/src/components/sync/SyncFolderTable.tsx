import { Folder } from "@phosphor-icons/react"
import type { AccountSyncSnapshot } from "@shared/types"
import {
  MODE_LABEL,
  MODE_SHORT,
  backfillTone,
  folderBackfillLabel,
  folderErrorLabel,
  folderErrorTitle,
  folderSnapshotLabel,
  folderStatusLabel,
  fullTime
} from "@/components/sync/sync-format"
import { cn } from "@/lib/utils"

export function SyncFolderTable({ account }: { account: AccountSyncSnapshot }) {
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
      <table className="w-full table-auto whitespace-nowrap border-separate border-spacing-0 text-mac-subheadline">
        {/* 表头用一层淡底，和卡片白底拉开层级 */}
        <thead className="text-mac-label-secondary">
          <tr>
            <th className="h-8 w-full pl-7 pr-2 text-left align-middle text-mac-caption font-semibold leading-8">文件夹</th>
            <th className="h-8 px-2 text-center align-middle text-mac-caption font-semibold leading-8">本地</th>
            <th
              className="h-8 px-2 text-center align-middle text-mac-caption font-semibold leading-8"
              title="本次会话最近一次 SELECT / STATUS 看到的服务端封数；重启后第一次扫描前为空"
            >
              服务端
            </th>
            <th className="h-8 px-2 text-center align-middle text-mac-caption font-semibold leading-8">未读</th>
            <th className="h-8 px-2 text-center align-middle text-mac-caption font-semibold leading-8">回溯</th>
            <th className="h-8 px-2 text-center align-middle text-mac-caption font-semibold leading-8">模式</th>
            <th className="h-8 px-2 text-center align-middle text-mac-caption font-semibold leading-8">状态</th>
          </tr>
        </thead>
        <tbody>
          {folders.map((folder) => {
            const folderDiff = folder.serverCount === null ? null : folder.serverCount - folder.localCount
            return (
              <tr
                key={folder.id}
                className="transition-colors hover:bg-foreground/[0.04] [&>td]:border-t [&>td]:border-foreground/[0.07]"
              >
                <td className="h-7 max-w-0 px-2 align-middle leading-7" title={folder.path}>
                  <span className="flex min-w-0 items-center gap-1.5">
                    <Folder className="size-3.5 shrink-0 text-muted-foreground/60" />
                    <span className="truncate">{folderSnapshotLabel(folder)}</span>
                  </span>
                </td>
                <td
                  className={cn(
                    "h-7 whitespace-nowrap px-2 text-center align-middle tabular-nums leading-7",
                    folderDiff !== null && folderDiff < 0 ? "text-muted-foreground" : "text-foreground/80"
                  )}
                  title={
                    folderDiff !== null && folderDiff < 0
                      ? `本地比服务端多 ${-folderDiff} 封，等待对账清理`
                      : undefined
                  }
                >
                  {folder.localCount}
                </td>
                <td
                  className={cn(
                    "h-7 whitespace-nowrap px-2 text-center align-middle tabular-nums leading-7",
                    folderDiff !== null && folderDiff > 0 ? "font-semibold text-primary" : "text-muted-foreground"
                  )}
                  title={
                    folderDiff !== null && folderDiff > 0
                      ? `服务端比本地多 ${folderDiff} 封，等待拉取`
                      : undefined
                  }
                >
                  {folder.serverCount ?? "—"}
                </td>
                <td
                  className={cn(
                    "h-7 whitespace-nowrap px-2 text-center align-middle tabular-nums leading-7",
                    folder.unreadCount > 0 ? "text-foreground/80" : "text-muted-foreground/60"
                  )}
                >
                  {folder.unreadCount}
                </td>
                <td
                  className={cn(
                    "h-7 truncate whitespace-nowrap px-2 text-center align-middle tabular-nums leading-7",
                    backfillTone(folder)
                  )}
                  title={folderBackfillLabel(folder)}
                >
                  {folderBackfillLabel(folder)}
                </td>
                <td
                  className="h-7 truncate whitespace-nowrap px-2 text-center align-middle leading-7"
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
                    "h-7 truncate whitespace-nowrap px-2 text-center align-middle leading-7",
                    folder.busy
                      ? "font-medium text-primary"
                      : folder.lastError
                        ? "font-medium text-destructive"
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
                  {folder.busy || !folder.lastError
                    ? folderStatusLabel(folder)
                    : folderErrorLabel(folder.lastError)}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </section>
  )
}
