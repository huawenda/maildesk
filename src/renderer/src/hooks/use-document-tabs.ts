import { useCallback, useState } from "react"
import type { Message } from "@/lib/message"

/**
 * 文档标签页：第一个固定是当前文件夹（id = "folder"），双击邮件追加一个邮件页签，
 * 侧栏「附件管理」打开一个单例的附件页签（id = "attachments"）。
 * 这里只管「开了哪些、当前是哪个」；页签标题与正文合并（detail）由 App 负责。
 */
export type DocumentTab = { kind: "mail"; message: Message } | { kind: "attachments" }

export const ATTACHMENTS_TAB_ID = "attachments"

const tabIdOf = (tab: DocumentTab): string =>
  tab.kind === "mail" ? tab.message.id : ATTACHMENTS_TAB_ID

export function useDocumentTabs() {
  const [tabs, setTabs] = useState<DocumentTab[]>([])
  const [activeId, setActiveId] = useState("folder")

  const activeTab = tabs.find((tab) => tabIdOf(tab) === activeId) ?? null
  const activeMessage = activeTab?.kind === "mail" ? activeTab.message : null
  const attachmentsOpen = tabs.some((tab) => tab.kind === "attachments")

  const open = useCallback((message: Message) => {
    setTabs((current) =>
      current.some((tab) => tab.kind === "mail" && tab.message.id === message.id)
        ? current
        : [...current, { kind: "mail", message }]
    )
    setActiveId(message.id)
  }, [])

  /** 附件管理页签是单例：已打开时只激活，不重复追加。 */
  const openAttachments = useCallback(() => {
    setTabs((current) =>
      current.some((tab) => tab.kind === "attachments") ? current : [...current, { kind: "attachments" }]
    )
    setActiveId(ATTACHMENTS_TAB_ID)
  }, [])

  const close = useCallback((id: string) => {
    setTabs((current) => current.filter((tab) => tabIdOf(tab) !== id))
    setActiveId((current) => (current === id ? "folder" : current))
  }, [])

  const activate = useCallback((id: string) => setActiveId(id), [])

  /** 删除/移动后清掉对应的邮件页签；当前页签被清掉就回到文件夹页签。 */
  const remove = useCallback((ids: Set<string> | string[]) => {
    const gone = ids instanceof Set ? ids : new Set(ids)
    if (gone.size === 0) return
    setTabs((current) =>
      current.filter((tab) => tab.kind === "attachments" || !gone.has(tab.message.id))
    )
    setActiveId((current) =>
      current !== "folder" && current !== ATTACHMENTS_TAB_ID && gone.has(current) ? "folder" : current
    )
  }, [])

  const reset = useCallback(() => setActiveId("folder"), [])

  return {
    tabs,
    activeId,
    activeMessage,
    attachmentsOpen,
    open,
    openAttachments,
    close,
    activate,
    remove,
    reset
  }
}
