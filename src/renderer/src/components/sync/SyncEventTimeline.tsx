import { useState } from "react"
import { CaretRight } from "@phosphor-icons/react"
import { ScrollArea } from "@/components/ui/scroll-area"
import { ACTIVE_STATES, STATE_LABEL, clock } from "@/components/sync/sync-format"
import { FIRST_SYNC_PHASE_LABEL } from "@/lib/first-sync"
import { syncEventAccountId } from "@/lib/sync-events"
import type { SyncEventLogEntry } from "@/lib/sync-log"
import { cn } from "@/lib/utils"

function EventRow({
  entry,
  accountOf,
  folderOf,
  pathOf
}: {
  entry: SyncEventLogEntry
  accountOf: (accountId?: string) => string
  folderOf: (folderId: string) => string
  pathOf: (path: string) => string
}) {
  const event = entry.event
  let text = ""
  let tone: "muted" | "active" | "error" | "success" = "muted"
  switch (event.type) {
    case "state": {
      const folder = event.status.folder ? `（${pathOf(event.status.folder)}）` : ""
      text = `状态 → ${STATE_LABEL[event.status.state]}${folder}${
        event.status.error ? `（${event.status.error}）` : ""
      }`
      tone =
        event.status.state === "error"
          ? "error"
          : event.status.state === "idling"
            ? "success"
            : ACTIVE_STATES.includes(event.status.state)
              ? "active"
              : "muted"
      break
    }
    case "progress":
      text = `${pathOf(event.folder)} 下载 ${event.fetched} / ${event.total ?? "?"}`
      tone = "active"
      break
    case "bodies":
      text = `正文 ${event.done} / ${event.total}${event.finished ? " · 完成" : ""}`
      tone = "active"
      break
    case "messages": {
      const folder = folderOf(event.folderId)
      text =
        event.added > 0
          ? `${folder} 新增 ${event.added} 封`
          : event.bodiesDone
            ? `${folder} 正文已写入`
            : `${folder} 列表已刷新`
      break
    }
    case "reconcile":
      text = `对账：新增 ${event.added} · 删除 ${event.removed} · 移动 ${event.moved} · 已读 ${event.flags}${
        event.folders ? ` · 文件夹 ${event.folders}` : ""
      }`
      break
    case "guard":
      text = `已阻止 ${pathOf(event.folder)} 的批量删除（${
        event.reason === "empty"
          ? "服务器返回空列表"
          : event.reason === "mass"
            ? "缺失过半"
            : "扫描不完整"
      }）`
      tone = "error"
      break
    case "recipients":
      text = `收件人姓名修正 ${event.updated} 封`
      break
    case "backfill":
      text = `补全 ${pathOf(event.folder)} ${event.done} / ${event.total}${event.finished ? " · 完成" : ""}`
      tone = "active"
      break
    case "folders":
      text = `文件夹清单已更新 · 新增 ${event.added} · 删除 ${event.removed}`
      tone = event.removed > 0 ? "error" : "muted"
      break
    case "first-sync": {
      const folder = event.folder ? `（${pathOf(event.folder)}）` : ""
      text = `首次同步 → ${FIRST_SYNC_PHASE_LABEL[event.phase]}${folder} · ${event.foldersDone} / ${event.foldersTotal} · 已落库 ${event.messagesFetched} 封${
        event.paused ? " · 已暂停" : ""
      }`
      tone = event.done ? "success" : event.error ? "error" : "active"
      break
    }
    case "archive":
      text = `归档：成功 ${event.archived} 封 · 跳过 ${event.skipped} 封 · 失败 ${event.failed} 封`
      tone = event.failed > 0 ? "error" : event.archived > 0 ? "success" : "muted"
      break
  }
  const accountId = syncEventAccountId(event)
  const account = accountOf(accountId)
  return (
    <div className="flex gap-2.5 py-[3px] text-mac-subheadline leading-5">
      <span className="w-14 shrink-0 pt-px text-right font-mono text-[11px] tabular-nums text-muted-foreground/80">
        {clock(entry.at)}
      </span>
      <span className="relative flex w-1.5 shrink-0 justify-center self-stretch" aria-hidden>
        <span
          className={cn(
            "mt-[7px] size-1.5 rounded-full",
            tone === "error"
              ? "bg-destructive"
              : tone === "success"
                ? "bg-success"
                : tone === "active"
                  ? "bg-primary"
                  : "bg-muted-foreground/35"
          )}
        />
      </span>
      <span
        className={cn(
          "min-w-0 flex-1",
          tone === "error"
            ? "text-destructive"
            : tone === "muted"
              ? "text-muted-foreground"
              : "text-foreground"
        )}
      >
        {account ? <span className="text-muted-foreground">{account} · </span> : null}
        {text}
      </span>
    </div>
  )
}

/** 最近事件时间线：折叠态只占一行，展开后显示本次会话最近 80 条事件。 */
export function SyncEventTimeline({
  events,
  accountNameOf,
  folderNameOf,
  folderPathOf
}: {
  events: SyncEventLogEntry[]
  accountNameOf: (accountId?: string) => string
  folderNameOf: (folderId: string) => string
  folderPathOf: (path: string) => string
}) {
  const [open, setOpen] = useState(false)
  return (
    <section className="flex min-h-0 flex-col overflow-hidden rounded-xl bg-foreground/[0.05]">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className="flex shrink-0 items-center gap-2 px-4 py-2.5 text-left transition-colors hover:bg-foreground/[0.04]"
        aria-expanded={open}
      >
        <span
          className={cn(
            "flex size-5 shrink-0 items-center justify-center rounded-[6px] transition-colors",
            open ? "bg-primary/10 text-primary" : "bg-foreground/[0.06] text-mac-label-secondary"
          )}
        >
          <CaretRight className={cn("size-3 shrink-0 transition-transform", open && "rotate-90")} />
        </span>
        <span className="text-mac-body font-medium text-foreground">最近事件</span>
        <span className="rounded-full bg-foreground/[0.06] px-1.5 py-0.5 text-mac-caption tabular-nums text-mac-label-secondary">
          {events.length} 条 · 仅本次会话
        </span>
      </button>
      {open ? (
        <ScrollArea
          className="max-h-[320px] min-h-[64px] border-t border-foreground/[0.07]"
          viewportClassName="px-4 pb-3 pt-2"
        >
          <div>
            {events.length === 0 ? (
              <div className="py-2 text-mac-caption text-mac-label-secondary">还没有收到同步事件</div>
            ) : (
              [...events]
                .slice(-80)
                .reverse()
                .map((entry, index) => (
                  <EventRow
                    key={`${entry.at}-${index}`}
                    entry={entry}
                    accountOf={accountNameOf}
                    folderOf={folderNameOf}
                    pathOf={folderPathOf}
                  />
                ))
            )}
          </div>
        </ScrollArea>
      ) : null}
    </section>
  )
}
