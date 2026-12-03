import type { Settings } from "@shared/types"
import { all, run } from "./index"

export const DEFAULT_SETTINGS: Settings = {
  density: "standard",
  sidebarCollapsed: false,
  fontSize: 14,
  pageSize: 200,
  remoteImages: true,
  autoRead: true,
  theme: "default",
  lightTheme: "default",
  darkTheme: "graphite",
  darkHtmlBody: false,
  standardThreeLines: false,
  groupHeadersNonCompact: true,
  stickyGroupHeaders: true,
  showTimeNonCompact: true,
  folderCount: "unread",
  closeToTray: false,
  windowRoundedCorners: true,
  fitWidth: false,
  attachmentPrefetch: true,
  // 0 = 无上限（服务器单附件最大 40 MB，实际等同 40 MB）
  attachmentPrefetchMaxMb: 0,
  // 沿用正文链历史上的默认并发；设置项可覆盖
  bodyConcurrency: 5,
  // 0 = 全部；保持与 PRD「同步时把正文一并落库」一致的默认行为
  bodyPrefetchDays: 0
}

export function getSettings(): Settings {
  const rows = all<{ key: string; value: string }>("SELECT key, value FROM setting")
  const stored: Record<string, unknown> = {}
  for (const row of rows) {
    try {
      stored[row.key] = JSON.parse(row.value)
    } catch {
      /* 坏值直接忽略，回落到默认 */
    }
  }
  return { ...DEFAULT_SETTINGS, ...stored } as Settings
}

export function setSettings(patch: Partial<Settings>): Settings {
  const entries = Object.entries(patch).filter(([, value]) => value !== undefined)
  for (const [key, value] of entries) {
    run(
      "INSERT INTO setting (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      key,
      JSON.stringify(value)
    )
  }
  return getSettings()
}
