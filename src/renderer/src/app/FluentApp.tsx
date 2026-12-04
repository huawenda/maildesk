import { useEffect, useMemo, useState } from "react"
import { FluentProvider, makeStyles, tokens } from "@fluentui/react-components"
import { Sidebar } from "../features/sidebar/Sidebar"
import { MessageList } from "../features/messages/MessageList"
import { Reader } from "../features/reader/Reader"
import { TitleBar } from "../layout/TitleBar"
import { DocumentTabs, type ExperimentTab } from "../layout/DocumentTabs"
import { mockFolders, mockMessages } from "../data/mock"
import { LIST_WIDTH, SIDEBAR_WIDTH } from "../layout"
import {
  EXPERIMENT_THEME_KEY,
  experimentThemes,
  readThemeMode,
  type ExperimentThemeMode
} from "../theme/experiment-theme"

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
  const [themeMode, setThemeMode] = useState<ExperimentThemeMode>(readThemeMode)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [folderId, setFolderId] = useState("inbox")
  const [selectedId, setSelectedId] = useState<string | null>("m-1")
  const [selectedIds, setSelectedIds] = useState<string[]>(["m-1"])
  const [openMailIds, setOpenMailIds] = useState<string[]>([])
  const [activeTab, setActiveTab] = useState("folder")

  useEffect(() => {
    window.localStorage.setItem(EXPERIMENT_THEME_KEY, themeMode)
  }, [themeMode])

  const messages = useMemo(
    () => mockMessages.filter((message) => message.folderId === folderId),
    [folderId]
  )
  const selected = mockMessages.find((message) => message.id === selectedId) ?? null
  const activeMessage =
    activeTab === "folder"
      ? selected
      : (mockMessages.find((message) => message.id === activeTab) ?? null)
  const folderLabel = mockFolders.find((folder) => folder.id === folderId)?.label ?? "邮件"

  const tabs: ExperimentTab[] = [
    { id: "folder", label: folderLabel, kind: "folder", closable: false },
    ...openMailIds.map((id) => ({
      id,
      label: mockMessages.find((message) => message.id === id)?.subject || "(无主题)",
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
      const from = messages.findIndex((message) => message.id === selectedId)
      const to = messages.findIndex((message) => message.id === id)
      if (from !== -1 && to !== -1) {
        const [start, end] = from < to ? [from, to] : [to, from]
        const ids = messages.slice(start, end + 1).map((message) => message.id)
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
      setSelectedIds(messages.map((message) => message.id))
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [activeTab, messages])

  const closeMailTab = (id: string) => {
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
                  const first = mockMessages.find((message) => message.folderId === id)?.id ?? null
                  setSelectedId(first)
                  setSelectedIds(first ? [first] : [])
                  setActiveTab("folder")
                }}
              />
            </div>
          )}
          <div className={styles.canvas}>
            <DocumentTabs
              tabs={tabs}
              active={activeTab}
              onSelect={(id) => {
                setActiveTab(id)
                if (id !== "folder") setSelectedId(id)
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
              {activeTab === "folder" ? (
                <div style={{ display: "flex", minWidth: 0, minHeight: 0 }}>
                  <MessageList
                    messages={messages}
                    selectedId={selectedId}
                    selectedIds={selectedIds}
                    onSelect={selectMessage}
                    onOpenTab={openMailTab}
                  />
                </div>
              ) : null}
              <Reader message={activeMessage} />
            </div>
          </div>
        </div>
      </div>
    </FluentProvider>
  )
}
