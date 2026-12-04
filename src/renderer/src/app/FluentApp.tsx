import { useEffect, useMemo, useRef, useState } from "react"
import {
  FluentProvider,
  Toast,
  ToastBody,
  ToastTitle,
  Toaster,
  makeStyles,
  tokens,
  useToastController
} from "@fluentui/react-components"
import { Sidebar } from "../features/sidebar/Sidebar"
import { MessageList } from "../features/messages/MessageList"
import { Reader } from "../features/reader/Reader"
import { AttachmentsPage } from "../features/attachments/AttachmentsPage"
import { AccountDialog, type ExperimentAccount } from "../features/account/AccountDialog"
import { SettingsDialog } from "../features/settings/SettingsDialog"
import { MoveCopyDialog, type TransferMode } from "../features/transfer/MoveCopyDialog"
import { TitleBar } from "../layout/TitleBar"
import { DocumentTabs, type ExperimentTab } from "../layout/DocumentTabs"
import { accountEmail, mockAttachments, mockFolders, mockMessages } from "../data/mock"
import type { MockMessage } from "../data/types"
import { LIST_WIDTH, SIDEBAR_WIDTH } from "../layout"
import {
  EXPERIMENT_THEME_KEY,
  experimentThemes,
  readThemeMode,
  type ExperimentThemeMode
} from "../theme/experiment-theme"
import {
  EXPERIMENT_FIT_WIDTH_KEY,
  EXPERIMENT_SIDEBAR_COLLAPSED_KEY,
  readBoolean,
  writeBoolean
} from "../theme/experiment-preferences"

const TOASTER_ID = "maildesk-experiment-toaster"

const useStyles = makeStyles({
  root: {
    display: "flex",
    flexDirection: "column",
    height: "100vh",
    minHeight: 0,
    backgroundColor: tokens.colorNeutralBackground1,
    color: tokens.colorNeutralForeground1,
    fontFamily: tokens.fontFamilyBase
  },
  main: {
    display: "grid",
    minHeight: 0,
    flex: 1
  },
  canvas: {
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
    minHeight: 0
  },
  content: {
    display: "grid",
    flex: 1,
    minWidth: 0,
    minHeight: 0
  }
})

export function FluentApp() {
  const styles = useStyles()
  const { dispatchToast } = useToastController(TOASTER_ID)
  const settingsButtonRef = useRef<HTMLButtonElement>(null)
  const accountButtonRef = useRef<HTMLButtonElement>(null)
  const readerMoreButtonRef = useRef<HTMLButtonElement>(null)
  const [account, setAccount] = useState<ExperimentAccount>({
    email: accountEmail,
    displayName: "MailDesk 实验账户",
    server: "imap.qq.com",
    port: 993,
    security: "ssl"
  })
  const [accountOpen, setAccountOpen] = useState(false)
  const [themeMode, setThemeMode] = useState<ExperimentThemeMode>(readThemeMode)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() =>
    readBoolean(EXPERIMENT_SIDEBAR_COLLAPSED_KEY)
  )
  const [fitWidth, setFitWidth] = useState(() => readBoolean(EXPERIMENT_FIT_WIDTH_KEY))
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [transferMode, setTransferMode] = useState<TransferMode | null>(null)
  const [folderId, setFolderId] = useState("inbox")
  const [messages, setMessages] = useState<MockMessage[]>(mockMessages)
  const [selectedId, setSelectedId] = useState<string | null>("m-1")
  const [selectedIds, setSelectedIds] = useState<string[]>(["m-1"])
  const [openMailIds, setOpenMailIds] = useState<string[]>([])
  const [attachmentsOpen, setAttachmentsOpen] = useState(false)
  const [activeTab, setActiveTab] = useState("folder")

  useEffect(() => {
    window.localStorage.setItem(EXPERIMENT_THEME_KEY, themeMode)
  }, [themeMode])

  useEffect(() => {
    writeBoolean(EXPERIMENT_SIDEBAR_COLLAPSED_KEY, sidebarCollapsed)
  }, [sidebarCollapsed])

  useEffect(() => {
    writeBoolean(EXPERIMENT_FIT_WIDTH_KEY, fitWidth)
  }, [fitWidth])

  const folderMessages = useMemo(
    () =>
      messages
        .filter((message) => message.folderId === folderId)
        .sort((a, b) => Date.parse(b.sentAt) - Date.parse(a.sentAt)),
    [messages, folderId]
  )
  const selected = messages.find((message) => message.id === selectedId) ?? null
  const activeMessage =
    activeTab === "folder"
      ? selected
      : (messages.find((message) => message.id === activeTab) ?? null)
  const folderLabel = mockFolders.find((folder) => folder.id === folderId)?.label ?? "邮件"

  const tabs: ExperimentTab[] = [
    { id: "folder", label: folderLabel, kind: "folder", closable: false },
    ...(attachmentsOpen
      ? [{ id: "attachments", label: "附件管理", kind: "attachments" as const, closable: true }]
      : []),
    ...openMailIds.map((id) => ({
      id,
      label: messages.find((message) => message.id === id)?.subject || "(无主题)",
      kind: "mail" as const,
      closable: true
    }))
  ]

  const openMailTab = (id: string) => {
    setOpenMailIds((current) => (current.includes(id) ? current : [...current, id]))
    setSelectedId(id)
    setSelectedIds([id])
    setActiveTab(id)
  }

  const selectMessage = (id: string, additive: boolean, range: boolean) => {
    if (range && selectedId) {
      const from = folderMessages.findIndex((message) => message.id === selectedId)
      const to = folderMessages.findIndex((message) => message.id === id)
      if (from !== -1 && to !== -1) {
        const [start, end] = from < to ? [from, to] : [to, from]
        const ids = folderMessages.slice(start, end + 1).map((message) => message.id)
        setSelectedIds(ids)
        setSelectedId(id)
        return
      }
    }
    if (additive) {
      setSelectedIds((current) => {
        if (current.includes(id)) {
          const next = current.filter((item) => item !== id)
          if (selectedId === id) setSelectedId(next[0] ?? null)
          return next
        }
        setSelectedId(id)
        return [...current, id]
      })
      return
    }
    setSelectedIds([id])
    setSelectedId(id)
  }

  useEffect(() => {
    if (activeTab !== "folder") return
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "a") return
      const target = event.target as HTMLElement | null
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return
      event.preventDefault()
      setSelectedIds(folderMessages.map((message) => message.id))
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [activeTab, folderMessages])

  const closeMailTab = (id: string) => {
    if (id === "attachments") {
      setAttachmentsOpen(false)
      if (activeTab === id) setActiveTab("folder")
      return
    }
    const index = openMailIds.indexOf(id)
    if (index === -1) return
    const remaining = openMailIds.filter((item) => item !== id)
    setOpenMailIds(remaining)
    if (activeTab !== id) return
    const next = remaining.length ? remaining[Math.min(index, remaining.length - 1)] : "folder"
    setActiveTab(next)
  }

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "w") return
      if (activeTab === "folder") return
      event.preventDefault()
      closeMailTab(activeTab)
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [activeTab, openMailIds])

  const transferIds =
    openMailIds.includes(activeTab)
      ? [activeTab]
      : selectedIds.length
        ? selectedIds
        : selectedId
          ? [selectedId]
          : []

  const handleTransfer = (targetId: string) => {
    if (!transferMode || transferIds.length === 0) return
    const target = mockFolders.find((folder) => folder.id === targetId)
    const targetLabel = target
      ? target.depth > 0
        ? `其他文件夹 / ${target.label}`
        : target.label
      : targetId

    if (transferMode === "move") {
      setMessages((current) =>
        current.map((message) =>
          transferIds.includes(message.id) ? { ...message, folderId: targetId } : message
        )
      )
      const remaining = folderMessages.find((message) => !transferIds.includes(message.id)) ?? null
      setSelectedId(remaining?.id ?? null)
      setSelectedIds(remaining ? [remaining.id] : [])
      setOpenMailIds((current) => current.filter((id) => !transferIds.includes(id)))
      if (transferIds.includes(activeTab)) setActiveTab("folder")
    }

    dispatchToast(
      <Toast>
        <ToastTitle>{transferMode === "move" ? "已移动" : "已复制"}</ToastTitle>
        <ToastBody>{`${transferIds.length} 封邮件 → ${targetLabel}`}</ToastBody>
      </Toast>,
      { intent: "success", timeout: 3000 }
    )
  }

  return (
    <FluentProvider theme={experimentThemes[themeMode]} style={{ height: "100%" }}>
      <div className={styles.root}>
        <TitleBar
          themeMode={themeMode}
          sidebarCollapsed={sidebarCollapsed}
          onToggleTheme={() => setThemeMode((mode) => (mode === "dark" ? "light" : "dark"))}
          onToggleSidebar={() => setSidebarCollapsed((value) => !value)}
        />
        <div
          className={styles.main}
          style={{
            gridTemplateColumns: sidebarCollapsed
              ? "minmax(0, 1fr)"
              : `${SIDEBAR_WIDTH}px minmax(0, 1fr)`
          }}
        >
          {sidebarCollapsed ? null : (
            <div style={{ display: "flex", minHeight: 0 }}>
              <Sidebar
                folders={mockFolders}
                selectedFolderId={folderId}
                onSelectFolder={(id) => {
                  setFolderId(id)
                  const first = messages.find((message) => message.folderId === id)?.id ?? null
                  setSelectedId(first)
                  setSelectedIds(first ? [first] : [])
                  setActiveTab("folder")
                }}
                onOpenSettings={() => setSettingsOpen(true)}
                onOpenAttachments={() => {
                  setAttachmentsOpen(true)
                  setActiveTab("attachments")
                }}
                attachmentsActive={activeTab === "attachments"}
                accountEmail={account.email}
                onOpenAccount={() => setAccountOpen(true)}
                settingsButtonRef={settingsButtonRef}
                accountButtonRef={accountButtonRef}
              />
            </div>
          )}
          <div className={styles.canvas}>
            <DocumentTabs
              tabs={tabs}
              active={activeTab}
              onSelect={(id) => {
                setActiveTab(id)
                if (openMailIds.includes(id)) setSelectedId(id)
              }}
              onClose={closeMailTab}
            />
            <div
              className={styles.content}
              style={{
                gridTemplateColumns:
                  activeTab === "folder" ? `${LIST_WIDTH}px minmax(0, 1fr)` : "minmax(0, 1fr)"
              }}
            >
              {activeTab === "attachments" ? (
                <AttachmentsPage
                  attachments={mockAttachments}
                  onOpenMail={openMailTab}
                  onNotify={(title, body) =>
                    dispatchToast(
                      <Toast>
                        <ToastTitle>{title}</ToastTitle>
                        <ToastBody>{body}</ToastBody>
                      </Toast>,
                      { intent: "success", timeout: 3000 }
                    )
                  }
                />
              ) : (
                <>
                  {activeTab === "folder" ? (
                    <div style={{ display: "flex", minWidth: 0, minHeight: 0 }}>
                      <MessageList
                        messages={folderMessages}
                        selectedId={selectedId}
                        selectedIds={selectedIds}
                        onSelect={selectMessage}
                        onOpenTab={openMailTab}
                      />
                    </div>
                  ) : null}
                  <Reader
                    message={activeMessage}
                    fitWidth={fitWidth}
                    onToggleFitWidth={setFitWidth}
                    onRequestTransfer={setTransferMode}
                    moreButtonRef={readerMoreButtonRef}
                  />
                </>
              )}
            </div>
          </div>
        </div>
      </div>
      <AccountDialog
        open={accountOpen}
        account={account}
        onOpenChange={(open) => {
          setAccountOpen(open)
          if (!open) window.setTimeout(() => accountButtonRef.current?.focus(), 0)
        }}
        onSave={(next) => {
          setAccount(next)
          dispatchToast(
            <Toast>
              <ToastTitle>账户已保存</ToastTitle>
              <ToastBody>{next.email} · 演示数据，不会真的连接</ToastBody>
            </Toast>,
            { intent: "success", timeout: 3000 }
          )
        }}
      />
      <SettingsDialog
        open={settingsOpen}
        onOpenChange={(open) => {
          setSettingsOpen(open)
          if (!open) window.setTimeout(() => settingsButtonRef.current?.focus(), 0)
        }}
        themeMode={themeMode}
        onThemeModeChange={setThemeMode}
        sidebarCollapsed={sidebarCollapsed}
        onSidebarCollapsedChange={setSidebarCollapsed}
        fitWidth={fitWidth}
        onFitWidthChange={setFitWidth}
      />
      <MoveCopyDialog
        open={transferMode !== null}
        mode={transferMode ?? "move"}
        count={transferIds.length}
        subject={transferIds.length === 1 ? activeMessage?.subject : undefined}
        folders={mockFolders}
        currentFolderId={folderId}
        onOpenChange={(open) => {
          if (open) return
          setTransferMode(null)
          window.setTimeout(() => readerMoreButtonRef.current?.focus(), 0)
        }}
        onConfirm={handleTransfer}
      />
      <Toaster toasterId={TOASTER_ID} position="bottom-end" />
    </FluentProvider>
  )
}
