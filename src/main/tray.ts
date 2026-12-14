import { app, BrowserWindow, Menu, Notification, Tray, nativeImage, nativeTheme, type NativeImage } from "electron"
import { join } from "node:path"
import { CH } from "@shared/channels"
import { all } from "./db"
import { countUnread, latestInFolder } from "./db/messages"
import { logger } from "./log"
import { isDev } from "./env"
import { onSyncEvent, syncNow } from "./sync/manager"

let tray: Tray | null = null
let unsubscribe: (() => void) | null = null
let themeListener: (() => void) | null = null
let tooltipTimer: NodeJS.Timeout | null = null
/** 通知合并窗口：首封到达后等 2s，把同一波新邮件合成一条 toast。 */
const NOTIFY_BATCH_MS = 2_000
let pendingNotify = new Map<string, number>()
let notifyTimer: NodeJS.Timeout | null = null

/** 打包后 resources 走 extraResources，开发期直接读仓库里的 resources/。 */
function resourcePath(name: string): string {
  return isDev
    ? join(app.getAppPath(), "resources", name)
    : join(process.resourcesPath, "resources", name)
}

/**
 * 托盘图标看的是 **Windows 任务栏底色**（与 app 主题无关）：深色任务栏用白 M、浅色用深 M。
 * 固定深灰 M 会在深色任务栏上变成看不见的影子。
 */
function trayImage(): NativeImage {
  const name = nativeTheme.shouldUseDarkColors ? "tray.png" : "tray-dark.png"
  const image = nativeImage.createFromPath(resourcePath(name))
  if (image.isEmpty()) logger.error("[tray] icon missing", resourcePath(name))
  return image
}

function unreadLabel(): string {
  const unread = countUnread()
  return unread > 0 ? "MailDesk · " + unread + " 封未读" : "MailDesk"
}

function refreshTooltip(): void {
  if (tray && !tray.isDestroyed()) tray.setToolTip(unreadLabel())
}

/** 本地数据变化（删除账户等）后强制刷新未读数：下一次 sync 事件可能要等很久。 */
export function refreshTrayTooltip(): void {
  refreshTooltip()
}

function notifyNewMail(folderId: string, force = false): void {
  const win = BrowserWindow.getAllWindows()[0]
  // 窗口在前台时不打扰：用户自己就能看见列表刷新
  if (!force && win && !win.isDestroyed() && win.isFocused()) return
  const latest = latestInFolder(folderId)
  if (!latest) return
  showNotification(latest, 1, 1)
}

type LatestMessage = NonNullable<ReturnType<typeof latestInFolder>>

function showNotification(latest: LatestMessage, total: number, folderCount: number): void {
  if (!Notification.isSupported()) return
  const title =
    total === 1 ? latest.fromName || latest.fromAddr || "新邮件" : `${total} 封新邮件`
  const body =
    total === 1
      ? latest.subject || latest.snippet || "（无主题）"
      : `${folderCount} 个文件夹 · 最新：${latest.subject || latest.snippet || "（无主题）"}`
  const notification = new Notification({ title, body, silent: false })
  notification.on("click", () => {
    const target = BrowserWindow.getAllWindows()[0]
    if (!target) return
    if (target.isMinimized()) target.restore()
    target.show()
    target.focus()
    // 打开对应的邮件页签；渲染层负责取摘要并落到阅读器
    target.webContents.send(CH.notifyOpen, latest.id)
  })
  notification.show()
  logger.info("[tray] notify", { total, folders: folderCount, title, messageId: latest.id })
}

/** 2s 合并窗口：批量新邮件只弹一条，避免一串 Toast 轰炸。 */
function queueNotify(folderId: string, count: number): void {
  const win = BrowserWindow.getAllWindows()[0]
  if (win && !win.isDestroyed() && win.isFocused()) return
  pendingNotify.set(folderId, (pendingNotify.get(folderId) ?? 0) + Math.max(1, count))
  if (notifyTimer) return
  notifyTimer = setTimeout(flushNotify, NOTIFY_BATCH_MS)
  notifyTimer.unref?.()
}

function flushNotify(): void {
  notifyTimer = null
  const batch = pendingNotify
  pendingNotify = new Map()
  if (batch.size === 0) return
  const win = BrowserWindow.getAllWindows()[0]
  if (win && !win.isDestroyed() && win.isFocused()) return
  let total = 0
  let latest: LatestMessage | null = null
  for (const [folderId, count] of batch) {
    total += count
    const item = latestInFolder(folderId)
    if (item && (!latest || (item.sentAt ?? 0) > (latest.sentAt ?? 0))) latest = item
  }
  if (!latest) return
  showNotification(latest, total, batch.size)
}

export function createTray(): Tray {
  tray = new Tray(trayImage())
  tray.setToolTip(unreadLabel())

  const onThemeUpdated = () => {
    if (tray && !tray.isDestroyed()) tray.setImage(trayImage())
  }
  nativeTheme.on("updated", onThemeUpdated)
  themeListener = () => nativeTheme.off("updated", onThemeUpdated)

  const showWindow = () => {
    const win = BrowserWindow.getAllWindows()[0]
    if (!win) {
      return
    }
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  }

  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "打开 MailDesk", click: showWindow },
      {
        label: "立即同步",
        click: () => void syncNow().catch((error) => logger.error("[tray] sync now failed", error))
      },
      { type: "separator" },
      {
        label: "退出",
        click: () => {
          tray?.destroy()
          app.quit()
        }
      }
    ])
  )
  tray.on("click", showWindow)

  unsubscribe = onSyncEvent((event) => {
    if (event.type === "state") refreshTooltip()
    if (event.type === "messages" && event.added > 0) {
      refreshTooltip()
      queueNotify(event.folderId, event.added)
    }
  })
  // 已读数也会变（打开邮件即已读），定时刷一次就够，不必为它加事件
  tooltipTimer = setInterval(refreshTooltip, 60_000)
  tooltipTimer.unref?.()

  return tray
}

/** 调试用：MAILDESK_TEST_NOTIFY=1 时启动 4s 后弹一条通知，验证 toast 通路。 */
export function testNotify(): void {
  const win = BrowserWindow.getAllWindows()[0]
  if (!win) return
  const folders = all<{ id: string }>("SELECT id FROM folder WHERE role = 'inbox' LIMIT 1")
  const folderId = folders[0]?.id
  if (folderId) notifyNewMail(folderId, true)
}

export function destroyTray(): void {
  unsubscribe?.()
  unsubscribe = null
  themeListener?.()
  themeListener = null
  if (tooltipTimer) {
    clearInterval(tooltipTimer)
    tooltipTimer = null
  }
  if (notifyTimer) {
    clearTimeout(notifyTimer)
    notifyTimer = null
  }
  pendingNotify = new Map()
  if (tray && !tray.isDestroyed()) tray.destroy()
  tray = null
}
