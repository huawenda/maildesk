/**
 * 主进程 → 渲染层广播的薄适配层：只在这里碰 Electron 窗口与通道名。
 */
import { BrowserWindow } from "electron"
import { CH } from "@shared/channels"
import type { EventKey, EventPayload } from "@shared/contract"
import type { AttachmentProgress, AttachmentStateEvent } from "@shared/types"
import { downloadTracker } from "./download-tracker"

export function broadcast<K extends EventKey>(key: K, payload: EventPayload<K>): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(CH[key], payload)
  }
}

/** 附件状态广播（附件管理页）：所有窗口都收，渲染层按 attachmentId 合并。 */
export function broadcastAttachmentState(event: AttachmentStateEvent): void {
  downloadTracker.recordState(event)
  broadcast("attachmentsState", event)
}

/** 附件进度广播：预取进度与手动下载共用同一通道，靠 source 区分。 */
export function broadcastAttachmentProgress(progress: AttachmentProgress): void {
  downloadTracker.recordProgress(progress)
  broadcast("attachmentsProgress", progress)
}
