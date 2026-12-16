/**
 * 实时数据源与演示数据源的统一接口。
 *
 * 业务 hook / 组件只依赖 `MailDataSource`，不再到处写 `live ? mail... : mock...`；
 * 演示分支全部收口在 `createDemoDataSource()` 里（仍由 `VITE_DEMO=1` 门控 mock 数据）。
 */
import { useMemo } from "react"
import type { Account, Folder, MessageDetail, MessageSummary } from "@shared/types"
import type { SearchScope } from "@/components/TitleBarSearch"
import { mail } from "@/lib/ipc"
import {
  detailToMessage,
  folderDisplayLabel,
  summaryToMessage,
  visibleNavList,
  type NavFolder
} from "@/lib/live"
import { folders as demoFolders, messages as seedMessages } from "@/lib/mock"
import type { Message } from "@/lib/message"

export interface SearchRequest {
  query: string
  scope: SearchScope
  limit: number
}

export interface MailDataSource {
  readonly live: boolean
  /** 搜索输入防抖（毫秒）：真实模式走 IPC，演示模式立即过滤 */
  readonly searchDelayMs: number
  initialMessages(): Message[]
  /** 演示模式侧栏总数用（真实模式返回空对象，计数来自 folder.totalCount） */
  initialFolderTotals(): Record<string, number>
  navFolders(folders: Folder[]): NavFolder[]
  listAccounts(): Promise<Account[]>
  listFolders(accountId?: string): Promise<Folder[]>
  listLocalFolders(): Promise<Folder[]>
  listFolderMessages(folderId: string): Promise<Message[]>
  getMessageDetail(id: string): Promise<MessageDetail | null>
  getMessageSummary(id: string): Promise<MessageSummary | null>
  unreadCounts(): Promise<Record<string, number>>
  setRead(ids: string[], read: boolean): Promise<void>
  setFlagged(ids: string[], flagged: boolean): Promise<void>
  /** 演示模式没有引擎：返回 null 表示不执行 */
  moveMessages(ids: string[], targetFolderId: string): Promise<{ moved: number; failed: number } | null>
  copyMessages(ids: string[], targetFolderId: string): Promise<{ copied: number; failed: number } | null>
  removeMessages(
    ids: string[],
    permanent: boolean
  ): Promise<{ deleted: number; failed: number } | null>
  markFolderRead(folderId: string): Promise<{ updated: number } | null>
  trashAllFolder(folderId: string): Promise<{ moved: number; failed: number } | null>
  emptyFolder(folderId: string): Promise<{ deleted: number; failed: number; stopped?: boolean } | null>
  emptyLocalFolder(folderId: string): Promise<{ deleted: number; failed: number } | null>
  reorderFolders(ids: string[]): Promise<void>
  removeAccount(id: string): Promise<void>
  ensureArchive(accountId: string): Promise<Folder | null>
  runSync(accountId?: string): Promise<void>
  search(request: SearchRequest): Promise<{ results: Message[]; total: number }>
}

function createRealDataSource(): MailDataSource {
  return {
    live: true,
    searchDelayMs: 200,
    initialMessages: () => [],
    initialFolderTotals: () => ({}),
    navFolders: (folders) => visibleNavList(folders),
    listAccounts: () => mail.accounts.list(),
    listFolders: (accountId) => mail.folders.list(accountId),
    listLocalFolders: () => mail.folders.local(),
    listFolderMessages: (folderId) =>
      mail.messages.list(folderId).then((list) => list.map(summaryToMessage)),
    getMessageDetail: (id) => mail.messages.get(id),
    getMessageSummary: (id) => mail.messages.summary(id),
    unreadCounts: () => mail.messages.unreadCounts(),
    setRead: (ids, read) => mail.messages.setRead(ids, read),
    setFlagged: (ids, flagged) => mail.messages.setFlagged(ids, flagged),
    moveMessages: (ids, targetFolderId) => mail.messages.move(ids, targetFolderId),
    copyMessages: (ids, targetFolderId) => mail.messages.copy(ids, targetFolderId),
    removeMessages: (ids, permanent) => mail.messages.remove(ids, permanent),
    markFolderRead: (folderId) => mail.folders.markRead(folderId),
    trashAllFolder: (folderId) => mail.folders.trashAll(folderId),
    emptyFolder: (folderId) => mail.folders.empty(folderId),
    emptyLocalFolder: (folderId) => mail.folders.emptyLocal(folderId),
    reorderFolders: (ids) => mail.folders.reorder(ids),
    removeAccount: (id) => mail.accounts.remove(id),
    ensureArchive: (accountId) => mail.folders.ensureArchive(accountId),
    runSync: (accountId) => mail.sync.now(accountId),
    search: async ({ query, scope, limit }) => {
      // 计数失败 / 旧 preload 没有 count 时不能让整次搜索失败：退回「只显示结果」
      const countPromise =
        typeof mail.search.count === "function"
          ? mail.search.count(query, { scope }).catch(() => 0)
          : Promise.resolve(0)
      const [result, count] = await Promise.all([
        mail.search.query(query, { limit, scope }),
        countPromise
      ])
      return { results: result.map(summaryToMessage), total: count }
    }
  }
}

const DEMO_NAV: NavFolder[] = demoFolders.map((folder) => ({
  id: folder.id,
  label: folder.label,
  icon: folder.icon,
  depth: 0,
  selectable: true,
  parentId: null
}))

function createDemoDataSource(): MailDataSource {
  // 演示模式：内存里维护已读/星标，供未读计数与列表重取保持一致
  const messages: Message[] = seedMessages.map((message) => ({ ...message }))

  const folderCounts = (): Record<string, number> => {
    const counts: Record<string, number> = {}
    for (const message of messages) {
      if (!(message.folderId in counts)) counts[message.folderId] = 0
      if (message.unread) counts[message.folderId] += 1
    }
    return counts
  }

  const patchMessages = (ids: Set<string>, patch: (message: Message) => Message) => {
    for (let index = 0; index < messages.length; index += 1) {
      if (ids.has(messages[index].id)) messages[index] = patch(messages[index])
    }
  }

  return {
    live: false,
    searchDelayMs: 0,
    initialMessages: () => [...messages],
    initialFolderTotals: () => {
      const totals: Record<string, number> = {}
      for (const message of messages) totals[message.folderId] = (totals[message.folderId] ?? 0) + 1
      return totals
    },
    navFolders: () => DEMO_NAV,
    listAccounts: async () => [],
    listFolders: async () => [],
    listLocalFolders: async () => [],
    listFolderMessages: async (folderId) => messages.filter((message) => message.folderId === folderId),
    getMessageDetail: async () => null,
    getMessageSummary: async (id) => {
      const message = messages.find((item) => item.id === id)
      if (!message) return null
      return {
        id: message.id,
        folderId: message.folderId,
        uid: 0,
        messageId: null,
        subject: message.subject,
        fromName: message.fromName,
        fromAddr: message.fromEmail,
        to: message.to.map((address) => ({ name: "", address })),
        cc: message.cc.map((address) => ({ name: "", address })),
        sentAt: new Date(message.date).getTime(),
        size: message.size,
        isRead: !message.unread,
        isFlagged: message.starred,
        hasHtml: false,
        hasAttachments: message.hasAttachments,
        snippet: message.snippet,
        archivedAt: null,
        labels: message.labels
      }
    },
    unreadCounts: async () => folderCounts(),
    setRead: async (ids, read) => {
      patchMessages(new Set(ids), (message) => ({ ...message, unread: !read }))
    },
    setFlagged: async (ids, flagged) => {
      patchMessages(new Set(ids), (message) => ({ ...message, starred: flagged }))
    },
    moveMessages: async () => null,
    copyMessages: async () => null,
    removeMessages: async () => null,
    markFolderRead: async () => null,
    trashAllFolder: async () => null,
    emptyFolder: async () => null,
    emptyLocalFolder: async () => null,
    reorderFolders: async () => undefined,
    removeAccount: async () => undefined,
    ensureArchive: async () => null,
    runSync: async () => undefined,
    search: async ({ query, scope }) => {
      const fields: Record<SearchScope, (message: Message) => string[]> = {
        all: (message) => [
          message.fromName,
          message.fromEmail,
          ...message.to,
          message.subject,
          ...message.body,
          message.snippet
        ],
        from: (message) => [message.fromName, message.fromEmail],
        to: (message) => message.to,
        subject: (message) => [message.subject],
        body: (message) => [...message.body, message.snippet]
      }
      const needle = query.toLowerCase()
      const matched = messages.filter((message) =>
        fields[scope](message).join(" ").toLowerCase().includes(needle)
      )
      return { results: matched, total: matched.length }
    }
  }
}

const realSource = createRealDataSource()
const demoSource = createDemoDataSource()

/** 实时/演示数据源切换只发生在这里。 */
export function useDataSource(hasAccounts: boolean): MailDataSource {
  return useMemo(() => (hasAccounts ? realSource : demoSource), [hasAccounts])
}

/** 文件夹展示名（附件页等复用）。 */
export function folderOptionLabel(folder: Folder): string {
  return folderDisplayLabel(folder)
}

/** 详情 → 视图模型（供 useMessageBody 等复用）。 */
export function toViewMessage(detail: MessageDetail): Message {
  return detailToMessage(detail)
}
