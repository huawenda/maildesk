import { startTransition, useCallback, useState } from "react"
import type { Message } from "@/lib/message"

/**
 * 文档标签页：第一个固定是当前文件夹（id = "folder"），双击邮件追加一个邮件页签，
 * 侧栏「附件管理」打开一个单例的附件页签（id = "attachments"），
 * 「同步状态」打开一个单例的同步页签（id = "sync-status"）。
 * 这里只管「开了哪些、当前是哪个」；页签标题与正文合并（detail）由 App 负责。
 */
export type DocumentTab =
  | { kind: "mail"; message: Message }
  | { kind: "attachments" }
  | { kind: "sync" }

export const ATTACHMENTS_TAB_ID = "attachments"
export const SYNC_TAB_ID = "sync-status"

const tabIdOf = (tab: DocumentTab): string => {
  if (tab.kind === "mail") return tab.message.id
  return tab.kind === "attachments" ? ATTACHMENTS_TAB_ID : SYNC_TAB_ID
}

export function useDocumentTabs() {
  const [tabs, setTabs] = useState<DocumentTab[]>([])
  const [activeId, setActiveId] = useState("folder")

  const activeTab = tabs.find((tab) => tabIdOf(tab) === activeId) ?? null
  const activeMessage = activeTab?.kind === "mail" ? activeTab.message : null
  const attachmentsOpen = tabs.some((tab) => tab.kind === "attachments")
  const syncOpen = tabs.some((tab) => tab.kind === "sync")

  const open = useCallback((message: Message) => {
    setTabs((current) =>
      current.some((tab) => tab.kind === "mail" && tab.message.id === message.id)
        ? current
        : [...current, { kind: "mail", message }]
    )
    // 切页签必须是 Transition，否则 View Transition 不会触发（2026-12-07）
    startTransition(() => setActiveId(message.id))
  }, [])

  /** 附件管理页签是单例：已打开时只激活，不重复追加。 */
  const openAttachments = useCallback(() => {
    setTabs((current) =>
      current.some((tab) => tab.kind === "attachments") ? current : [...current, { kind: "attachments" }]
    )
    startTransition(() => setActiveId(ATTACHMENTS_TAB_ID))
  }, [])

  /** 同步状态页签同样是单例。 */
  const openSync = useCallback(() => {
    setTabs((current) =>
      current.some((tab) => tab.kind === "sync") ? current : [...current, { kind: "sync" }]
    )
    startTransition(() => setActiveId(SYNC_TAB_ID))
  }, [])

  /**
   * 关闭页签：只有关掉的正好是当前页签时才换焦点，并且切到它右侧相邻的页签
   * （没有右侧就取左侧），不能一律退回文件夹页签——那会让中间页签的关闭总跳回第一个。
   * 返回关闭后的当前页签 id，供调用方同步列表选中项。
   */
  const close = useCallback(
    (id: string): string => {
      const index = tabs.findIndex((tab) => tabIdOf(tab) === id)
      if (index === -1) return activeId
      const remaining = tabs.filter((_, itemIndex) => itemIndex !== index)
      setTabs(remaining)
      if (activeId !== id) return activeId
      const next = remaining.length
        ? tabIdOf(remaining[Math.min(index, remaining.length - 1)])
        : "folder"
      startTransition(() => setActiveId(next))
      return next
    },
    [tabs, activeId]
  )

  const activate = useCallback((id: string) => {
    startTransition(() => setActiveId(id))
  }, [])

  /** 删除/移动后清掉对应的邮件页签；当前页签被清掉就回到文件夹页签。 */
  const remove = useCallback((ids: Set<string> | string[]) => {
    const gone = ids instanceof Set ? ids : new Set(ids)
    if (gone.size === 0) return
    setTabs((current) =>
      current.filter((tab) => tab.kind !== "mail" || !gone.has(tab.message.id))
    )
    setActiveId((current) =>
      current !== "folder" &&
      current !== ATTACHMENTS_TAB_ID &&
      current !== SYNC_TAB_ID &&
      gone.has(current)
        ? "folder"
        : current
    )
  }, [])

  const reset = useCallback(() => {
    startTransition(() => setActiveId("folder"))
  }, [])

  /** 关闭所有页签（邮件 + 附件管理 + 同步状态），只留第一个文件夹页签。 */
  const closeAll = useCallback(() => {
    setTabs([])
    startTransition(() => setActiveId("folder"))
  }, [])

  return {
    tabs,
    activeId,
    activeMessage,
    attachmentsOpen,
    syncOpen,
    open,
    openAttachments,
    openSync,
    close,
    closeAll,
    activate,
    remove,
    reset
  }
}
