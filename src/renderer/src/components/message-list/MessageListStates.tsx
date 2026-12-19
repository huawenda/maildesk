import type { ReactNode } from "react"
import { Tray } from "@phosphor-icons/react"
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"

const GROUP_HEIGHT = 24

export function SkeletonRows({ rowHeight, compact }: { rowHeight: number; compact: boolean }) {
  if (compact) {
    return (
      <div className="flex flex-col">
        {Array.from({ length: Math.ceil(600 / (rowHeight + GROUP_HEIGHT)) }, (_, index) => (
          <div key={index} className="flex flex-col">
            {index === 0 ? <Skeleton className="h-6 w-full rounded-none bg-muted/40" /> : null}
            <div className="flex items-center gap-2 pl-2 pr-3" style={{ height: rowHeight }}>
              <Skeleton className="h-2.5 w-[26%] bg-muted" />
              <Skeleton className="h-2.5 flex-1 bg-muted/70" />
              <Skeleton className="h-2.5 w-[68px] bg-muted/60" />
              <Skeleton className="h-2.5 w-[40px] bg-muted/60" />
            </div>
          </div>
        ))}
      </div>
    )
  }
  return (
    <div className="flex flex-col gap-0.5 pt-1">
      {Array.from({ length: Math.ceil(600 / rowHeight) }, (_, index) => (
        <div key={index} className="flex items-center gap-2.5 rounded-lg pl-2 pr-3" style={{ height: rowHeight }}>
          <Skeleton className="size-7 shrink-0 rounded-full bg-muted" />
          <div className="flex min-w-0 flex-1 flex-col justify-center gap-2">
            <Skeleton className="h-3 w-1/3 bg-muted" />
            <Skeleton className="h-3.5 w-4/5 bg-muted" />
            <Skeleton className="h-3 w-2/3 bg-muted/70" />
          </div>
        </div>
      ))}
    </div>
  )
}

export function EmptyList({
  searching,
  noAccounts,
  syncing = false,
  syncHint
}: {
  searching: boolean
  noAccounts: boolean
  syncing?: boolean
  syncHint?: ReactNode
}) {
  if (syncing && !searching) {
    return (
      <Empty className="h-full gap-2 p-0 text-muted-foreground">
        <EmptyMedia className="mb-0">
          <Spinner className="size-8 text-mac-accent/70" />
        </EmptyMedia>
        <EmptyHeader>
          <EmptyTitle className="text-mac-body font-normal text-muted-foreground">
            首次同步进行中
          </EmptyTitle>
          {syncHint ? (
            <EmptyDescription className="text-mac-callout opacity-80 tabular-nums">
              {syncHint}
            </EmptyDescription>
          ) : null}
        </EmptyHeader>
      </Empty>
    )
  }
  if (noAccounts) {
    return (
      <Empty className="h-full gap-2 p-0 text-muted-foreground">
        <EmptyMedia className="mb-0">
          <Tray className="size-8 opacity-40" />
        </EmptyMedia>
        <EmptyHeader>
          <EmptyTitle className="text-mac-body font-normal text-muted-foreground">
            还没有配置账户
          </EmptyTitle>
          <EmptyDescription className="text-mac-callout opacity-70">
            点标题栏左上角的 ☰ 菜单 →「添加账户…」添加你的 IMAP 邮箱
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    )
  }
  return (
    <Empty className="h-full gap-2 p-0 text-muted-foreground">
      <EmptyMedia className="mb-0">
        <Tray className="size-8 opacity-40" />
      </EmptyMedia>
      <EmptyHeader>
        <EmptyTitle className="text-mac-body font-normal text-muted-foreground">
          {searching ? "没有匹配的邮件" : "这个文件夹还是空的"}
        </EmptyTitle>
      </EmptyHeader>
    </Empty>
  )
}
