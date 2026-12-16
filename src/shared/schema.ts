import { z } from "zod"

export const securitySchema = z.enum(["tls", "starttls", "tls-insecure", "starttls-insecure", "none"])
export const densitySchema = z.enum(["compact", "standard"])

export const accountInputSchema = z.object({
  email: z.string().trim().email(),
  displayName: z.string().trim().max(80).optional(),
  imapHost: z.string().trim().min(1).max(255),
  imapPort: z.number().int().min(1).max(65535),
  security: securitySchema,
  username: z.string().trim().min(1).max(255),
  password: z.string().min(1).max(1024),
  accent: z.string().trim().max(24).optional(),
  /** 历史回溯边界（天）；null / 0 = 全部 */
  syncDays: z.number().int().min(0).max(3650).nullable().optional()
})

export const accountCreateSchema = accountInputSchema.extend({
  /** 保存前在向导第二步勾选的文件夹路径；缺省时系统文件夹默认启用 */
  enabledPaths: z.array(z.string().min(1).max(1024)).max(2000).optional()
})

export const accountPatchSchema = accountInputSchema.partial().extend({
  password: z.string().min(1).max(1024).optional()
})

export const idSchema = z.string().min(1).max(64)

export const settingsSchema = z.object({
  density: densitySchema,
  sidebarCollapsed: z.boolean(),
  fontSize: z.number().int().min(12).max(18),
  pageSize: z.number().int().min(20).max(5000),
  remoteImages: z.boolean(),
  autoRead: z.boolean(),
  theme: z.enum(["default", "mist", "warm", "mono", "graphite", "linear", "raycast", "mono-dark"]),
  darkHtmlBody: z.boolean(),
  standardThreeLines: z.boolean(),
  groupHeadersNonCompact: z.boolean(),
  stickyGroupHeaders: z.boolean(),
  showTimeNonCompact: z.boolean(),
  folderCountModes: z.record(z.string(), z.enum(["unread", "total"])),
  closeToTray: z.boolean(),
  windowRoundedCorners: z.boolean(),
  fitWidth: z.boolean(),
  attachmentPrefetch: z.boolean(),
  attachmentPrefetchMaxMb: z.number().int().min(0).max(1024),
  bodyConcurrency: z.number().int().min(1).max(6),
  bodyPrefetchDays: z.number().int().min(0).max(3650)
})

export const settingsPatchSchema = settingsSchema.partial()

/** 归档规则：客户端只接受这些字段，lastRun* 由主进程回写，不允许用户覆盖 */
export const archiveRuleInputSchema = z.object({
  enabled: z.boolean(),
  months: z.number().int().min(1).max(120),
  scope: z.enum(["inbox", "all"]),
  batchSize: z.number().int().min(10).max(500)
})

export const archivePreviewSchema = archiveRuleInputSchema

export const localFolderNameSchema = z.string().trim().min(1).max(60)

export const listQuerySchema = z.object({
  folderId: idSchema
})

export const searchQuerySchema = z.object({
  q: z.string().trim().min(1).max(200),
  opts: z
    .object({
      folderId: idSchema.optional(),
      accountId: idSchema.optional(),
      limit: z.number().int().min(1).max(5000).optional(),
      scope: z.enum(["all", "from", "to", "subject", "body"]).optional()
    })
    .optional()
})

export const attachmentRefSchema = z.object({
  messageId: idSchema,
  attachmentId: idSchema
})

export const attachmentListQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  status: z.enum(["all", "downloaded", "downloading", "missing"]).optional(),
  accountId: idSchema.optional(),
  folderId: idSchema.optional(),
  offset: z.number().int().min(0).max(1_000_000),
  limit: z.number().int().min(1).max(500),
  sort: z.enum(["time", "size", "name"]).optional(),
  direction: z.enum(["asc", "desc"]).optional()
})

export const attachmentLocateSchema = attachmentRefSchema.extend({
  action: z.enum(["reveal", "copy"])
})

export const attachmentBatchSchema = z.object({
  items: z.array(attachmentRefSchema).min(1).max(1000)
})
