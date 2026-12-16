import type { ReactNode } from "react"
import { cn } from "@/lib/utils"
import { Sidebar } from "@/components/Sidebar"
import type { LocalFolderAction } from "@/components/LocalFolderDialog"
import type { useFolders } from "@/hooks/use-folders"
import type { useMailActions } from "@/hooks/use-mail-actions"
import type { useDocumentTabs } from "@/hooks/use-document-tabs"
import type { useSearch } from "@/hooks/use-search"
import type { useSettings } from "@/hooks/use-settings"
import type { useSidebarPeek } from "@/hooks/use-sidebar-peek"
import type { MailDataSource } from "@/lib/data-source"
import { describeIpcError } from "@/lib/ipc"

export interface SidebarPanelProps {
  folders: ReturnType<typeof useFolders>
  actions: ReturnType<typeof useMailActions>
  tabs: ReturnType<typeof useDocumentTabs>
  settings: ReturnType<typeof useSettings>
  search: ReturnType<typeof useSearch>
  dataSource: MailDataSource
  syncLabel: ReactNode
  peek: ReturnType<typeof useSidebarPeek>
  ctx: {
    accountEmail?: string
    activeLabel: string | null
    hasAccounts: boolean
    collapsed: boolean
    syncing: boolean
    syncState: string
    switchFolder: (id: string) => void
    onClosePeek: () => void
    onOpenSettings: () => void
    setFolderPickerOpen: (open: boolean) => void
    setMailboxOpen: (open: boolean) => void
    setArchiveOpen: (open: boolean) => void
    setNewLocalFolderOpen: (open: boolean) => void
    setLocalFolderAction: (action: LocalFolderAction | null) => void
    setActiveLabel: React.Dispatch<React.SetStateAction<string | null>>
    showNotice: (message: string, tone?: "neutral" | "error") => void
    refreshFolders: () => void
    setSelectedId: (id: string | null) => void
  }
}

/** 侧栏宽度：白卡左边距、gap 宽度、面板宽度都用它 */
const SIDEBAR_WIDTH = 220

/** 侧栏面板：把 folders / actions / tabs 接到 <Sidebar> 上，避免 App 里堆 50 个属性。 */
export function SidebarPanel({
  folders,
  actions,
  tabs,
  settings,
  search,
  dataSource,
  syncLabel,
  peek,
  ctx
}: SidebarPanelProps) {
  const {
    liveFolders,
    setLiveFolders,
    localFolders,
    unreadCounts,
    folderId,
    navList,
    sidebarLocalFolders,
    fallbackFolderTotals,
    trashFolder
  } = folders
  const {
    accountEmail,
    activeLabel,
    hasAccounts,
    collapsed,
    syncing,
    syncState,
    switchFolder,
    onClosePeek,
    onOpenSettings,
    setFolderPickerOpen,
    setMailboxOpen,
    setArchiveOpen,
    setNewLocalFolderOpen,
    setLocalFolderAction,
    setActiveLabel,
    showNotice,
    refreshFolders,
    setSelectedId
  } = ctx

  return (
    <>
      {/* 画布左上圆角的缺口：不要直接透出 `.app-backdrop`——它是未叠材质的原色，
          和紧邻的侧栏 / 标题栏（都叠了一层 `mac-material-sidebar`）会有可见色差。
          这里只在圆角处补一块同材质的小方块，让缺口与侧栏同色（2026-12-14 用户反馈）。 */}
      {collapsed ? null : (
        <div
          aria-hidden
          className="pointer-events-none absolute top-0 z-0 size-3 mac-material-sidebar"
          style={{ left: SIDEBAR_WIDTH }}
        />
      )}
      {/* 侧栏 = gap（只占位）+ 绝对定位面板（2026-11-27，对齐 shadcn Peek & Pin / OpenCode）：
          · peek 时 gap 保持 0、面板用 transform 滑入 → 画布一帧都不动；
          · 停靠/收起时动的是 gap 的宽度 → 画布右移/左移；
          · 面板始终是同一个 Sidebar 实例，不卸载，文件夹折叠状态与滚动位置都不会丢。 */}
      <div
        aria-hidden="true"
        className="shrink-0 transition-[width] duration-200 ease-out motion-reduce:transition-none"
        style={{ width: collapsed ? 0 : SIDEBAR_WIDTH }}
      />
      <div
        className={cn(
          // 容器必须透明：`bg-background` 会成为侧栏材质 backdrop-filter 的最近背景，
          // 把侧栏糊成一块实色、与标题栏（直接采样 .app-backdrop）产生色差（2026-12-07 实测）。
          // 透明后侧栏与标题栏同源，抽屉态还能透出被遮住的内容，更像毛玻璃。
          "absolute inset-y-0 left-0 z-30 w-[220px] overflow-hidden",
          "transition-transform duration-200 ease-out motion-reduce:transition-none",
          collapsed && !peek.peeking ? "-translate-x-full pointer-events-none" : "translate-x-0",
          // 浮层态不再加 box-shadow：阴影上缘会和标题栏的 `border-b` 叠成双线（2026-12-07 用户两次反馈），
          // 抽屉只用右侧那 1px 描边表达浮起，边界干净。
          collapsed && peek.peeking && "shadow-none"
        )}
        inert={collapsed && !peek.peeking}
        onMouseEnter={peek.cancel}
        onMouseLeave={peek.closeSoon}
      >
        <Sidebar
      accountEmail={accountEmail}
      onOpenSettings={onOpenSettings}
      folders={navList}
      folderId={folderId}
      activeLabel={activeLabel}
      unreadOf={(id) => unreadCounts[id] ?? 0}
      totalOf={(id) =>
        liveFolders.find((folder) => folder.id === id)?.totalCount ??
        localFolders.find((folder) => folder.id === id)?.totalCount ??
        fallbackFolderTotals[id] ??
        0
      }
      countModeOf={(id) => settings.folderCountModes[id] ?? "unread"}
      onSetCountMode={(id, mode) =>
        settings.setFolderCountModes((current) => {
          const next = { ...current }
          // 未读数是默认口径，不占存储
          if (mode === "unread") delete next[id]
          else next[id] = mode
          return next
        })
      }
      onSelectFolder={(id) => {
        switchFolder(id)
        // 抽屉式侧栏里选完箱子就收回去，别挡着列表（2026-11-27）
        if (collapsed) onClosePeek()
      }}
      onManageFolders={() => setFolderPickerOpen(true)}
      onMarkAllRead={(id) => void actions.markFolderRead(id)}
      onEmptyFolder={actions.requestEmptyFolder}
      onReorderFolders={(ids) => {
        // 先乐观更新本地顺序（和写库用同一套 100+index），松手即落位，不等 IPC 回来；
        // 写库失败再拉一次真实顺序把它纠正回来
        setLiveFolders((current) =>
          current.map((folder) => {
            const index = ids.indexOf(folder.id)
            return index >= 0 ? { ...folder, sortOrder: 100 + index } : folder
          })
        )
        void dataSource
          .reorderFolders(ids)
          .then(() => refreshFolders())
          .catch((error) => {
            showNotice("排序保存失败 · " + describeIpcError(error))
            refreshFolders()
          })
      }}
      onManageMailbox={() => setMailboxOpen(true)}
      onOpenArchive={() => setArchiveOpen(true)}
      attachmentsActive={tabs.activeId === "attachments"}
      onOpenAttachments={() => {
        tabs.openAttachments()
        if (collapsed) onClosePeek()
      }}
      localFolders={sidebarLocalFolders}
      onCreateLocalFolder={() => setNewLocalFolderOpen(true)}
      onRenameLocalFolder={(folder) => setLocalFolderAction({ mode: "rename", folder })}
      onDeleteLocalFolder={(folder) => setLocalFolderAction({ mode: "delete", folder })}
      onEmptyLocalTrash={(id) => void actions.requestEmptyLocalTrash(id)}
      onSelectLabel={(label) => {
        setActiveLabel((current) => (current === label ? null : label))
        search.setQuery("")
        setSelectedId(null)
        if (collapsed) onClosePeek()
      }}
      showLabels={!hasAccounts}
      trashFolderId={trashFolder?.id}
      trashCount={trashFolder?.totalCount ?? 0}
      onEmptyTrash={actions.requestEmptyTrash}
      syncing={syncing}
      syncLabel={syncLabel}
      syncFailed={syncState === "error"}
      onSync={actions.runSync}
          onOpenSyncStatus={() => {
            tabs.openSync()
            if (collapsed) onClosePeek()
          }}
        />
        {/* 浮层态的描边（2026-11-27）：右边把抽屉和列表分开。
            上边不再自己画线——折叠态标题栏已经有 `border-b`，两条 1px 会叠成双线（2026-12-07 用户反馈）。
            必须用绝对定位的 1px 线而不是 border——border 会占掉面板内侧 1px，从「抽屉」停靠成「展开」时
            这条边框消失，侧栏内容会突然上/右移 1px，看起来就是抖一下（用户实测反馈）。 */}
        {collapsed && peek.peeking && (
          <div className="pointer-events-none absolute inset-y-0 right-0 w-px bg-border" />
        )}
      </div>
    </>
  )
}
