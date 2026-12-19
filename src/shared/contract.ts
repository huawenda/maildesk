/**
 * IPC 契约的唯一来源。
 *
 * - `INVOKE`：渲染层 → 主进程通道的入参 schema；键集合与 `InvokeResults` 一致。
 * - `InvokeResults`：每个 invoke 通道的返回类型；preload 的 `MailApi` 实现与主进程 handler
 *   都在编译期受它约束（返回值对不上、方法返回类型对不上都会报错）。
 * - `EventPayloads` + `EVENT_KEYS`：主进程 → 渲染层的事件通道与 payload 类型。
 *
 * 通道名本身仍由 `channels.ts` 维护；`check:docs` 负责核对三张表与 `CH` 的键对齐。
 */
import { z, type ZodType } from "zod"
import { CH } from "./channels"
import {
  accountCreateSchema,
  accountPatchSchema,
  archivePreviewSchema,
  archiveRuleInputSchema,
  attachmentBatchSchema,
  attachmentListQuerySchema,
  attachmentLocateSchema,
  attachmentRefSchema,
  idSchema,
  listQuerySchema,
  localFolderNameSchema,
  searchQuerySchema,
  settingsPatchSchema
} from "./schema"
import type {
  Account,
  AppInfo,
  ArchivePreview,
  ArchiveProgress,
  ArchiveResult,
  ArchiveRule,
  ArchiveState,
  AttachmentBatchState,
  AttachmentBatchSummary,
  AttachmentListItem,
  AttachmentPreviewResult,
  AttachmentProgress,
  AttachmentSaveResult,
  AttachmentStateEvent,
  DiscoveryResult,
  DownloadTask,
  Folder,
  FolderEmptyProgress,
  FolderUsage,
  MessageDetail,
  MessageSummary,
  Settings,
  SyncEvent,
  SyncOverview,
  SyncStatus,
  TestResult
} from "./types"

const hexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/)
const chromeSchema = z.object({ background: hexColorSchema, symbol: hexColorSchema })
const externalUrlSchema = z.string().url().max(2048)

// 这些 payload 与旧版 handler 内的局部 schema 一致；放进契约后 handler 只写业务逻辑。
const readPayloadSchema = z.object({ ids: z.array(idSchema).min(1).max(500), read: z.boolean() })
const flagPayloadSchema = z.object({ ids: z.array(idSchema).min(1).max(500), flagged: z.boolean() })
const movePayloadSchema = z.object({
  ids: z.array(idSchema).min(1).max(500),
  targetFolderId: idSchema
})
const deletePayloadSchema = z.object({
  ids: z.array(idSchema).min(1).max(500),
  permanent: z.boolean().optional()
})
const updatePayloadSchema = z.object({ id: idSchema, patch: accountPatchSchema })
const folderPathsSchema = z.array(z.string().max(1024)).max(5000)

/** 每个 invoke 通道的返回类型。结构必须与 `MailApi` 对应方法一致（preload 处做编译期检查）。 */
export interface InvokeResults {
  appInfo: AppInfo
  appOpenExternal: void
  appChrome: void
  appLogPath: string
  appOpenLogFolder: boolean

  windowMinimize: void
  windowToggleMaximize: void
  windowClose: void
  windowStateGet: boolean

  accountsList: Account[]
  accountsTest: TestResult
  accountsDiscover: DiscoveryResult
  accountsCreate: Account
  accountsUpdate: Account
  accountsRemove: void

  foldersList: Folder[]
  foldersScan: Folder[]
  foldersSetEnabled: Folder[]
  foldersReorder: void
  foldersMarkRead: { updated: number }
  foldersEmpty: { deleted: number; failed: number; stopped?: boolean }
  foldersTrashAll: { moved: number; failed: number }
  foldersEmptyLocal: { deleted: number; failed: number }
  foldersEmptyStop: boolean
  foldersUsage: FolderUsage[]
  foldersLocal: Folder[]
  foldersEnsureArchive: Folder | null
  foldersCreateLocal: Folder
  foldersRenameLocal: Folder
  foldersDeleteLocal: { deleted: number }

  archiveRule: ArchiveRule
  archiveSave: ArchiveRule
  archivePreview: ArchivePreview
  archiveRun: ArchiveResult
  archiveStop: boolean
  archiveState: ArchiveState
  devResetFirstSync: { removedMessages: number }

  messagesList: MessageSummary[]
  messagesGet: MessageDetail
  messagesSummary: MessageSummary | null
  messagesSetRead: void
  messagesSetFlagged: void
  messagesUnreadCounts: Record<string, number>
  messagesMove: { moved: number; failed: number }
  messagesCopy: { copied: number; failed: number }
  messagesDelete: { deleted: number; failed: number }

  attachmentsSave: AttachmentSaveResult
  attachmentsSaveAll: {
    saved: number
    failed: number
    savedIds: string[]
    failedIds: string[]
    dir?: string
    error?: string
  }
  attachmentsPreview: AttachmentPreviewResult
  attachmentsOpen: { ok: boolean; error?: string; path?: string }
  attachmentsDownloads: DownloadTask[]
  attachmentsClearDownloads: number
  attachmentsCancel: boolean
  attachmentsReveal: boolean
  attachmentsList: { items: AttachmentListItem[]; total: number }
  attachmentsDownload: { ok: boolean; path?: string; error?: string }
  attachmentsLocate: { ok: boolean; path?: string }
  attachmentsDelete: { ok: boolean; error?: string }
  attachmentsBatchDownload: AttachmentBatchSummary
  attachmentsBatchSave: AttachmentBatchSummary
  attachmentsBatchRemove: AttachmentBatchSummary
  attachmentsBatchCancel: boolean

  searchQuery: MessageSummary[]
  searchCount: number

  syncNow: void
  syncStatus: SyncStatus
  syncOverview: SyncOverview
  syncReconnect: boolean
  syncPauseFirst: void
  syncResumeFirst: void

  settingsGet: Settings
  settingsSet: Settings
}

/**
 * 通道 → 入参 schema。统一单 payload：无参通道用 `z.undefined()`。
 * `accountsTest` / `accountsDiscover` 保持旧行为（校验失败返回 `{ ok: false }` 结果对象而不是抛错），
 * 因此交给 handler 自己 safeParse，这里声明为 unknown。
 */
export const INVOKE = {
  appInfo: { payload: z.undefined() },
  appOpenExternal: { payload: externalUrlSchema },
  appChrome: { payload: chromeSchema },
  appLogPath: { payload: z.undefined() },
  appOpenLogFolder: { payload: z.undefined() },

  windowMinimize: { payload: z.undefined() },
  windowToggleMaximize: { payload: z.undefined() },
  windowClose: { payload: z.undefined() },
  windowStateGet: { payload: z.undefined() },

  accountsList: { payload: z.undefined() },
  accountsTest: { payload: z.unknown() },
  accountsDiscover: { payload: z.unknown() },
  accountsCreate: { payload: accountCreateSchema },
  accountsUpdate: { payload: updatePayloadSchema },
  accountsRemove: { payload: idSchema },

  foldersList: { payload: idSchema.optional() },
  foldersScan: { payload: idSchema },
  foldersSetEnabled: { payload: z.object({ accountId: idSchema, paths: folderPathsSchema }) },
  foldersReorder: { payload: z.array(idSchema).max(500) },
  foldersMarkRead: { payload: idSchema },
  foldersEmpty: { payload: idSchema },
  foldersTrashAll: { payload: idSchema },
  foldersEmptyLocal: { payload: idSchema },
  foldersEmptyStop: { payload: idSchema },
  foldersUsage: { payload: idSchema },
  foldersLocal: { payload: z.undefined() },
  foldersEnsureArchive: { payload: idSchema },
  foldersCreateLocal: { payload: localFolderNameSchema },
  foldersRenameLocal: { payload: z.object({ id: idSchema, name: localFolderNameSchema }) },
  foldersDeleteLocal: { payload: idSchema },

  archiveRule: { payload: idSchema },
  archiveSave: { payload: z.object({ accountId: idSchema, rule: archiveRuleInputSchema }) },
  archivePreview: { payload: z.object({ accountId: idSchema, rule: archivePreviewSchema }) },
  archiveRun: { payload: idSchema },
  archiveStop: { payload: idSchema },
  archiveState: { payload: idSchema },
  devResetFirstSync: { payload: idSchema },

  messagesList: { payload: listQuerySchema },
  messagesGet: { payload: idSchema },
  messagesSummary: { payload: idSchema },
  messagesSetRead: { payload: readPayloadSchema },
  messagesSetFlagged: { payload: flagPayloadSchema },
  messagesUnreadCounts: { payload: z.undefined() },
  messagesMove: { payload: movePayloadSchema },
  messagesCopy: { payload: movePayloadSchema },
  messagesDelete: { payload: deletePayloadSchema },

  attachmentsSave: { payload: attachmentRefSchema },
  attachmentsSaveAll: { payload: idSchema },
  attachmentsPreview: { payload: attachmentRefSchema },
  attachmentsOpen: { payload: attachmentRefSchema },
  attachmentsDownloads: { payload: z.undefined() },
  attachmentsCancel: { payload: idSchema },
  attachmentsReveal: { payload: idSchema },
  attachmentsClearDownloads: { payload: z.undefined() },
  attachmentsList: { payload: attachmentListQuerySchema },
  attachmentsDownload: { payload: attachmentRefSchema },
  attachmentsLocate: { payload: attachmentLocateSchema },
  attachmentsDelete: { payload: attachmentRefSchema },
  attachmentsBatchDownload: { payload: attachmentBatchSchema },
  attachmentsBatchSave: { payload: attachmentBatchSchema },
  attachmentsBatchRemove: { payload: attachmentBatchSchema },
  attachmentsBatchCancel: { payload: idSchema },

  searchQuery: { payload: searchQuerySchema },
  searchCount: { payload: searchQuerySchema },

  syncNow: { payload: idSchema.optional() },
  syncStatus: { payload: idSchema.optional() },
  syncOverview: { payload: z.undefined() },
  syncReconnect: { payload: idSchema },
  syncPauseFirst: { payload: idSchema },
  syncResumeFirst: { payload: idSchema },

  settingsGet: { payload: z.undefined() },
  settingsSet: { payload: settingsPatchSchema }
} satisfies Record<keyof InvokeResults, { payload: ZodType }>

export type InvokeKey = keyof typeof INVOKE & keyof InvokeResults & keyof typeof CH
export type InvokePayload<K extends InvokeKey> = z.infer<(typeof INVOKE)[K]["payload"]>
export type InvokeResult<K extends InvokeKey> = InvokeResults[K]

/** 主进程 → 渲染层的事件 payload。`attachmentsDownloads` 同时用于 invoke 与广播（历史约定）。 */
export interface EventPayloads {
  windowStateEvent: boolean
  foldersEmptyProgress: FolderEmptyProgress
  archiveProgress: ArchiveProgress
  attachmentsProgress: AttachmentProgress
  attachmentsDownloads: DownloadTask[]
  attachmentsBatch: AttachmentBatchState
  attachmentsState: AttachmentStateEvent
  syncEvent: SyncEvent
  notifyOpen: string
}

export const EVENT_KEYS = [
  "windowStateEvent",
  "foldersEmptyProgress",
  "archiveProgress",
  "attachmentsProgress",
  "attachmentsDownloads",
  "attachmentsBatch",
  "attachmentsState",
  "syncEvent",
  "notifyOpen"
] as const satisfies readonly (keyof EventPayloads)[]

export type EventKey = (typeof EVENT_KEYS)[number]
export type EventPayload<K extends EventKey> = EventPayloads[K]
