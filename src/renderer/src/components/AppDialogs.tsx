import { lazy, useRef } from "react"
import type { Account } from "@shared/types"
import { AccountDialog } from "@/components/AccountDialog"
import { FolderPickerDialog } from "@/components/FolderPickerDialog"
import { EmptyFolderDialog } from "@/components/EmptyFolderDialog"
import { PurgeDialog } from "@/components/PurgeDialog"
import { DeleteAccountDialog } from "@/components/DeleteAccountDialog"
import { TransferDialog } from "@/components/TransferDialog"
import { NewFolderDialog } from "@/components/NewFolderDialog"
import { LocalFolderDialog, type LocalFolderAction } from "@/components/LocalFolderDialog"
import { Deferred } from "@/components/Deferred"
import type { useSettings } from "@/hooks/use-settings"
import type { useDocumentTabs } from "@/hooks/use-document-tabs"
import type { useFolders } from "@/hooks/use-folders"
import type { useMailActions } from "@/hooks/use-mail-actions"
import type { Message } from "@/lib/message"
import { mail } from "@/lib/ipc"

const SettingsDialog = lazy(() =>
  import("@/components/SettingsDialog").then((module) => ({ default: module.SettingsDialog }))
)
const ArchiveDialog = lazy(() =>
  import("@/components/ArchiveDialog").then((module) => ({ default: module.ArchiveDialog }))
)
const MailboxManageDialog = lazy(() =>
  import("@/components/MailboxManageDialog").then((module) => ({ default: module.MailboxManageDialog }))
)
const ShortcutDialog = lazy(() =>
  import("@/components/ShortcutDialog").then((module) => ({ default: module.ShortcutDialog }))
)

type Setter<T> = React.Dispatch<React.SetStateAction<T>>

export interface AppDialogsProps {
  settings: ReturnType<typeof useSettings>
  settingsOpen: boolean
  setSettingsOpen: (open: boolean) => void
  accountsCtx: {
    accounts: Account[]
    setAccounts: Setter<Account[]>
    activeAccountId: string | null
    setActiveAccountId: Setter<string | null>
    onboarding: boolean
    setOnboarding: (value: boolean) => void
    accountsOpen: boolean
    setAccountsOpen: (open: boolean) => void
    accountEditingId: string | null
    version?: string
    switchAccount: (id: string) => void
  }
  folders: ReturnType<typeof useFolders>
  actions: ReturnType<typeof useMailActions>
  ui: {
    mailboxOpen: boolean
    setMailboxOpen: (open: boolean) => void
    archiveOpen: boolean
    setArchiveOpen: (open: boolean) => void
    newLocalFolderOpen: boolean
    setNewLocalFolderOpen: (open: boolean) => void
    localFolderAction: LocalFolderAction | null
    setLocalFolderAction: (action: LocalFolderAction | null) => void
    shortcutsOpen: boolean
    setShortcutsOpen: (open: boolean) => void
    folderPickerOpen: boolean
    setFolderPickerOpen: (open: boolean) => void
    accountToDelete: Account | null
    setAccountToDelete: (account: Account | null) => void
    deletingAccount: boolean
    selfAccountEmail?: string
  }
  ctx: {
    tabs: ReturnType<typeof useDocumentTabs>
    setItems: Setter<Message[]>
    setSelectedId: Setter<string | null>
    setSelectedIds: Setter<string[]>
    dropFolderCache: (accountId: string | null, folderId: string) => void
    refreshFolders: () => void
    refreshAll: () => void
    showNotice: (message: string, tone?: "neutral" | "error") => void
    removeAccount: () => Promise<void>
    openAddAccount: () => void
  }
}

/** 全部弹窗：状态与回调由 App 持有，这里只负责渲染与「从设置打开子弹窗后返回设置」的栈行为。 */
export function AppDialogs({ settings, settingsOpen, setSettingsOpen, accountsCtx, folders, actions, ui, ctx }: AppDialogsProps) {
  const {
    accounts,
    setAccounts,
    activeAccountId,
    setActiveAccountId,
    onboarding,
    setOnboarding,
    accountsOpen,
    setAccountsOpen,
    accountEditingId,
    version,
    switchAccount
  } = accountsCtx
  const {
    liveFolders,
    localFolders,
    navList,
    folderId,
    setFolderId,
    inboxFolderId
  } = folders
  const {
    tabs,
    setItems,
    setSelectedId,
    setSelectedIds,
    dropFolderCache,
    refreshFolders,
    refreshAll,
    showNotice,
    removeAccount,
    openAddAccount
  } = ctx

  // 从设置里打开的子弹层（账户 / 同步状态 / 选择文件夹）：关闭后回到设置
  const returnToSettings = useRef(false)
  const openFromSettings = (open: () => void) => {
    returnToSettings.current = true
    setSettingsOpen(false)
    open()
  }
  const closeChildDialog = (setOpen: (open: boolean) => void) => (open: boolean) => {
    setOpen(open)
    if (!open && returnToSettings.current) {
      returnToSettings.current = false
      setSettingsOpen(true)
    }
  }

  return (
    <>
      <Deferred open={settingsOpen}>
        <SettingsDialog
          open={settingsOpen}
          onClose={() => setSettingsOpen(false)}
          density={settings.density}
          onDensityChange={settings.setDensity}
          fontSize={settings.fontSize}
          onFontSizeChange={settings.setFontSize}
          pageSize={settings.pageSize}
          onPageSizeChange={settings.setPageSize}
          standardThreeLines={settings.standardThreeLines}
          onStandardThreeLinesChange={settings.setStandardThreeLines}
          groupHeadersNonCompact={settings.groupHeadersNonCompact}
          onGroupHeadersNonCompactChange={settings.setGroupHeadersNonCompact}
          stickyGroupHeaders={settings.stickyGroupHeaders}
          onStickyGroupHeadersChange={settings.setStickyGroupHeaders}
          showTimeNonCompact={settings.showTimeNonCompact}
          onShowTimeNonCompactChange={settings.setShowTimeNonCompact}
          folderCountModes={settings.folderCountModes}
          onFolderCountModesChange={settings.setFolderCountModes}
          closeToTray={settings.closeToTray}
          onCloseToTrayChange={settings.setCloseToTray}
          windowRoundedCorners={settings.windowRoundedCorners}
          onWindowRoundedCornersChange={settings.setWindowRoundedCorners}
          attachmentPrefetch={settings.attachmentPrefetch}
          onAttachmentPrefetchChange={settings.setAttachmentPrefetch}
          attachmentPrefetchMaxMb={settings.attachmentPrefetchMaxMb}
          onAttachmentPrefetchMaxMbChange={settings.setAttachmentPrefetchMaxMb}
          bodyConcurrency={settings.bodyConcurrency}
          onBodyConcurrencyChange={settings.setBodyConcurrency}
          bodyPrefetchDays={settings.bodyPrefetchDays}
          onBodyPrefetchDaysChange={settings.setBodyPrefetchDays}
          remoteImages={settings.remoteImages}
          onRemoteImagesChange={settings.setRemoteImages}
          autoRead={settings.autoRead}
          onAutoReadChange={settings.setAutoRead}
          theme={settings.theme}
          onThemeChange={settings.setTheme}
          darkHtmlBody={settings.darkHtmlBody}
          onDarkHtmlBodyChange={settings.setDarkHtmlBody}
          accounts={accounts}
          activeAccountId={activeAccountId}
          version={version}
          onAddAccount={() => openFromSettings(openAddAccount)}
          onOpenSyncStatus={() => {
            // 同步状态现在是页签，不是子弹层：关掉设置后直接打开页签
            returnToSettings.current = false
            setSettingsOpen(false)
            tabs.openSync()
          }}
          onOpenFolderPicker={() => openFromSettings(() => ui.setFolderPickerOpen(true))}
          onOpenLogs={() => {
            void mail.app
              .openLogFolder()
              .then((ok) => {
                if (!ok) showNotice("没有找到日志文件")
              })
              .catch(() => showNotice("打开日志文件夹失败"))
          }}
          onOpenShortcuts={() => openFromSettings(() => ui.setShortcutsOpen(true))}
        />
      </Deferred>

      <EmptyFolderDialog
        target={actions.emptyTarget}
        busy={actions.emptying}
        onCancel={actions.cancelEmptyFolder}
        onConfirm={() => void actions.performEmptyFolder()}
      />

      <PurgeDialog
        target={actions.purgeTarget}
        busy={actions.purging}
        onCancel={actions.cancelPurge}
        onConfirm={() => void actions.performPurge()}
      />

      <DeleteAccountDialog
        email={ui.accountToDelete?.email ?? null}
        busy={ui.deletingAccount}
        onCancel={() => ui.setAccountToDelete(null)}
        onConfirm={() => void removeAccount()}
      />

      <Deferred open={ui.mailboxOpen}>
        <MailboxManageDialog
          open={ui.mailboxOpen}
          accountId={activeAccountId}
          accountEmail={ui.selfAccountEmail}
          folders={liveFolders}
          localFolders={localFolders}
          onClose={() => ui.setMailboxOpen(false)}
          onEmptyFolder={actions.emptyFolderFromManager}
          onEmptyLocalFolder={actions.emptyLocalFolderFromManager}
        />
      </Deferred>

      <Deferred open={ui.archiveOpen}>
        <ArchiveDialog
          open={ui.archiveOpen}
          accountId={activeAccountId}
          accountEmail={ui.selfAccountEmail}
          onClose={() => ui.setArchiveOpen(false)}
          onArchived={() => {
            dropFolderCache(activeAccountId, folderId)
            refreshAll()
          }}
        />
      </Deferred>

      <NewFolderDialog
        open={ui.newLocalFolderOpen}
        onClose={() => ui.setNewLocalFolderOpen(false)}
        onCreated={refreshFolders}
      />

      <LocalFolderDialog
        action={ui.localFolderAction}
        onClose={() => ui.setLocalFolderAction(null)}
        onDone={(done) => {
          refreshFolders()
          if (done.mode !== "delete") return
          // 删文件夹要关掉其中邮件的页签、清缓存；当前正停在这个文件夹就落回归档/收件箱
          const ids = tabs.tabs.flatMap((tab) =>
            tab.kind === "mail" && tab.message.folderId === done.folder.id ? [tab.message.id] : []
          )
          tabs.remove(ids)
          dropFolderCache(activeAccountId, done.folder.id)
          if (folderId === done.folder.id) {
            setItems([])
            setSelectedId(null)
            setSelectedIds([])
            const rest = localFolders.filter((folder) => folder.id !== done.folder.id)
            const fallback =
              rest.find((folder) => folder.archiveAccountId === activeAccountId) ??
              rest.find((folder) => folder.role === "trash") ??
              rest[0]
            if (fallback) setFolderId(fallback.id)
            else if (inboxFolderId) setFolderId(inboxFolderId)
          }
          showNotice(`已删除「${done.folder.name}」`, "neutral")
        }}
      />

      <TransferDialog
        request={actions.transfer}
        accountEmail={ui.selfAccountEmail}
        serverFolders={navList}
        localFolders={localFolders}
        currentFolderId={folderId}
        onClose={actions.cancelTransfer}
        onConfirm={actions.confirmTransfer}
      />

      <AccountDialog
        open={accountsOpen || onboarding}
        required={onboarding}
        onOpenChange={closeChildDialog(setAccountsOpen)}
        accounts={accounts}
        editingId={accountEditingId}
        onChanged={(next, createdId) => {
          setAccounts(next)
          setOnboarding(false)
          if (createdId) {
            // 新账户保存后立刻切过去：停在旧账户上会看不到首轮同步，像「没连上」
            switchAccount(createdId)
            showNotice("账户已添加，正在后台同步", "neutral")
            return
          }
          setActiveAccountId((current) =>
            current && next.some((item) => item.id === current) ? current : next[0]?.id ?? null
          )
        }}
      />

      <Deferred open={ui.shortcutsOpen}>
        <ShortcutDialog
          open={ui.shortcutsOpen}
          onOpenChange={closeChildDialog(ui.setShortcutsOpen)}
        />
      </Deferred>

      <FolderPickerDialog
        open={ui.folderPickerOpen}
        onOpenChange={closeChildDialog(ui.setFolderPickerOpen)}
        accountId={activeAccountId}
        onSaved={refreshFolders}
      />
    </>
  )
}
