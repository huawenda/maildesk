import { lazy, memo, Suspense, ViewTransition, type ComponentProps, type ReactNode } from "react"
import type { Account } from "@shared/types"
import { MessageList } from "@/components/MessageList"
import type { AttachmentFolderOptions } from "@/hooks/use-folders"
import type { Message } from "@/lib/message"
import { cn } from "@/lib/utils"

const SyncStatusPage = lazy(() =>
  import("@/components/SyncStatusPage").then((module) => ({ default: module.SyncStatusPage }))
)
// 附件管理页只有开了页签才用，同样拆出去；首次打开会先按空内容挂载，chunk 到位后再渲染
const AttachmentsPage = lazy(() =>
  import("@/components/AttachmentsPage").then((module) => ({ default: module.AttachmentsPage }))
)
/** 邮件列表只在数据/布局变化时重渲染：App 的其它状态（弹窗、页签、同步事件）不再带它一起跑 */
const MemoMessageList = memo(MessageList)

export interface WorkspacePaneProps {
  collapsed: boolean
  attachments: {
    mounted: boolean
    active: boolean
    accounts: Account[]
    folders: AttachmentFolderOptions
    query: string
    onQueryChange: (query: string) => void
    onOpenMessage: (id: string) => void
  }
  sync: { open: boolean; active: boolean }
  tabs: { activeId: string; syncOpen: boolean }
  listProps: ComponentProps<typeof MessageList>
  activeMessage: Message | null
  activeReader: ReactNode
  selectedReader: ReactNode
  startResize: ComponentProps<"div">["onPointerDown"]
  resetListWidth: () => void
}

/** 画布区：附件页 / 同步状态页 / 文件夹列表 + 阅读器。 */
export function WorkspacePane({
  collapsed,
  attachments,
  sync,
  tabs,
  listProps,
  activeMessage,
  activeReader,
  selectedReader,
  startResize,
  resetListWidth
}: WorkspacePaneProps) {
  return (
    <div
      className={cn(
        // 画布区（列表 + 阅读器）：文档页签已合并进标题栏，白卡从标题栏下方开始，
        // 不再画上 / 左框线（2026-12-07 用户要求），只保留侧栏展开时的左上圆角。
        "relative z-10 flex min-w-0 flex-1 flex-col overflow-hidden bg-card",
        collapsed ? "rounded-none" : "rounded-tl-lg"
      )}
    >
      {attachments.mounted ? (
        <div className={cn("flex min-h-0 flex-1 flex-col", !attachments.active && "hidden")}>
          <Suspense fallback={null}>
            <AttachmentsPage
              active={attachments.active}
              accounts={attachments.accounts}
              folders={attachments.folders}
              query={attachments.query}
              onQueryChange={attachments.onQueryChange}
              onOpenMessage={attachments.onOpenMessage}
            />
          </Suspense>
        </div>
      ) : null}
      {sync.open ? (
        <div className={cn("flex min-h-0 flex-1 flex-col", !sync.active && "hidden")}>
          <Suspense fallback={null}>
            <SyncStatusPage active={sync.active} />
          </Suspense>
        </div>
      ) : null}
      {attachments.active || sync.active ? null : (
        <ViewTransition key={tabs.activeId} enter="tab-switch-in" exit="tab-switch-out" default="none">
          {activeMessage ? (
            <div className="flex min-h-0 flex-1">{activeReader}</div>
          ) : (
            <div className="flex min-h-0 flex-1">
              <MemoMessageList {...listProps} />
              {/* 1px 分隔线本身就是拖拽把手：5px 命中区，跨在两栏边界上 */}
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label="拖动调整列表宽度"
                title="拖动调整列表宽度，双击复位"
                onPointerDown={startResize}
                onDoubleClick={resetListWidth}
                className="group relative z-10 -ml-[2px] mr-[-3px] w-[5px] shrink-0 cursor-col-resize"
              >
                {/* 线固定落在整数像素上（left:2px），不能用 -translate-x-1/2，否则半像素会被抗锯齿成 2px */}
                <span
                  className={cn(
                    "list-divider absolute inset-y-0 left-[2px] w-px transition-colors",
                    "bg-table-line group-hover:bg-primary/70"
                  )}
                />
              </div>
              {selectedReader}
            </div>
          )}
        </ViewTransition>
      )}
    </div>
  )
}
