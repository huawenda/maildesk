import { useCallback, useEffect, useRef, useState } from "react"
import { mail } from "@/lib/ipc"
import { reportError } from "@/lib/report-error"
import { normalizeDensity, readStored, store, type Density } from "@/lib/preferences"
import { normalizeTheme } from "@/lib/theme"
import type { Settings, ThemeName } from "@shared/types"

/**
 * 界面设置：SQLite 是唯一事实来源，localStorage 只做首帧防闪缓存。
 *
 * 启动时读一次 `settings:get`；本地改动先写 localStorage（density / sidebarCollapsed /
 * fontSize，防首帧闪），读数完成后才回写 SQLite。`ready` 挡住挂载初期的回写，
 * 否则会把默认值覆盖掉用户已保存的设置。
 */
export function useSettings() {
  const [density, setDensity] = useState<Density>(() =>
    normalizeDensity(readStored("maildesk.density", "standard"))
  )
  const [collapsed, setCollapsed] = useState<boolean>(() => readStored("maildesk.sidebarCollapsed", false))
  const [fontSize, setFontSize] = useState<number>(() => readStored("maildesk.fontSize", 14))
  const [pageSize, setPageSize] = useState<number>(200)
  const [remoteImages, setRemoteImages] = useState<boolean>(true)
  const [autoRead, setAutoRead] = useState<boolean>(true)
  const [theme, setTheme] = useState<ThemeName>(() =>
    normalizeTheme(readStored<ThemeName>("maildesk.theme", "default"))
  )
  const [darkHtmlBody, setDarkHtmlBody] = useState<boolean>(false)
  const [standardThreeLines, setStandardThreeLines] = useState<boolean>(false)
  const [groupHeadersNonCompact, setGroupHeadersNonCompact] = useState<boolean>(true)
  const [stickyGroupHeaders, setStickyGroupHeaders] = useState<boolean>(true)
  const [showTimeNonCompact, setShowTimeNonCompact] = useState<boolean>(true)
  const [folderCountModes, setFolderCountModes] = useState<Record<string, "unread" | "total">>({})
  const [closeToTray, setCloseToTray] = useState<boolean>(false)
  const [windowRoundedCorners, setWindowRoundedCorners] = useState<boolean>(true)
  // 阅读器「适配宽度」：localStorage 镜像一份，首帧不闪
  const [fitWidth, setFitWidth] = useState<boolean>(() => readStored("maildesk.fitWidth", false))
  const [attachmentPrefetch, setAttachmentPrefetch] = useState<boolean>(true)
  const [attachmentPrefetchMaxMb, setAttachmentPrefetchMaxMb] = useState<number>(0)
  const [bodyConcurrency, setBodyConcurrency] = useState<number>(5)
  const [bodyPrefetchDays, setBodyPrefetchDays] = useState<number>(0)

  const ready = useRef(false)

  useEffect(() => {
    let cancelled = false
    mail.settings
      .get()
      .then((settings) => {
        if (cancelled) return
        setDensity(normalizeDensity(settings.density))
        setCollapsed(settings.sidebarCollapsed)
        setFontSize(settings.fontSize)
        setPageSize(settings.pageSize)
        setRemoteImages(settings.remoteImages)
        setAutoRead(settings.autoRead)
        setTheme(normalizeTheme(settings.theme))
        setDarkHtmlBody(settings.darkHtmlBody)
        setStandardThreeLines(settings.standardThreeLines)
        setGroupHeadersNonCompact(settings.groupHeadersNonCompact)
        setStickyGroupHeaders(settings.stickyGroupHeaders)
        setShowTimeNonCompact(settings.showTimeNonCompact)
        setFolderCountModes(settings.folderCountModes)
        setCloseToTray(settings.closeToTray)
        setWindowRoundedCorners(settings.windowRoundedCorners)
        setFitWidth(settings.fitWidth)
        setAttachmentPrefetch(settings.attachmentPrefetch)
        setAttachmentPrefetchMaxMb(settings.attachmentPrefetchMaxMb)
        setBodyConcurrency(settings.bodyConcurrency)
        setBodyPrefetchDays(settings.bodyPrefetchDays)
      })
      .catch((error) => reportError("读取设置失败", error, { quiet: true }))
      .finally(() => {
        ready.current = true
      })
    return () => {
      cancelled = true
    }
  }, [])

  const [saveError, setSaveError] = useState<number | null>(null)
  const persist = useCallback((patch: Partial<Settings>) => {
    void mail.settings.set(patch).catch(() => setSaveError(Date.now()))
  }, [])

  useEffect(() => {
    store("maildesk.density", density)
    if (ready.current) persist({ density })
  }, [density, persist])

  useEffect(() => {
    store("maildesk.sidebarCollapsed", collapsed)
    if (ready.current) persist({ sidebarCollapsed: collapsed })
  }, [collapsed, persist])

  useEffect(() => {
    store("maildesk.fontSize", fontSize)
    if (ready.current) persist({ fontSize })
  }, [fontSize, persist])

  useEffect(() => {
    store("maildesk.fitWidth", fitWidth)
    if (ready.current) persist({ fitWidth })
  }, [fitWidth, persist])

  useEffect(() => {
    if (!ready.current) return
    persist({ pageSize })
  }, [pageSize, persist])

  useEffect(() => {
    if (!ready.current) return
    persist({ remoteImages })
  }, [remoteImages, persist])

  useEffect(() => {
    if (!ready.current) return
    persist({ autoRead })
  }, [autoRead, persist])

  useEffect(() => {
    store("maildesk.theme", theme)
    if (!ready.current) return
    persist({ theme })
  }, [theme, persist])

  useEffect(() => {
    if (!ready.current) return
    persist({ darkHtmlBody })
  }, [darkHtmlBody, persist])

  useEffect(() => {
    if (!ready.current) return
    persist({ standardThreeLines })
  }, [standardThreeLines, persist])

  useEffect(() => {
    if (!ready.current) return
    persist({ groupHeadersNonCompact })
  }, [groupHeadersNonCompact, persist])

  useEffect(() => {
    if (!ready.current) return
    persist({ stickyGroupHeaders })
  }, [stickyGroupHeaders, persist])

  useEffect(() => {
    if (!ready.current) return
    persist({ showTimeNonCompact })
  }, [showTimeNonCompact, persist])

  useEffect(() => {
    if (!ready.current) return
    persist({ folderCountModes })
  }, [folderCountModes, persist])

  useEffect(() => {
    if (!ready.current) return
    persist({ closeToTray })
  }, [closeToTray, persist])

  useEffect(() => {
    if (!ready.current) return
    persist({ windowRoundedCorners })
  }, [windowRoundedCorners, persist])

  useEffect(() => {
    if (!ready.current) return
    persist({ attachmentPrefetch })
  }, [attachmentPrefetch, persist])

  useEffect(() => {
    if (!ready.current) return
    persist({ attachmentPrefetchMaxMb })
  }, [attachmentPrefetchMaxMb, persist])

  useEffect(() => {
    if (!ready.current) return
    persist({ bodyConcurrency })
  }, [bodyConcurrency, persist])

  useEffect(() => {
    if (!ready.current) return
    persist({ bodyPrefetchDays })
  }, [bodyPrefetchDays, persist])

  return {
    density,
    setDensity,
    collapsed,
    setCollapsed,
    fontSize,
  pageSize,
  setPageSize,
    setFontSize,
    remoteImages,
    setRemoteImages,
    autoRead,
    setAutoRead,
    theme,
    setTheme,
    darkHtmlBody,
    setDarkHtmlBody,
    standardThreeLines,
    setStandardThreeLines,
    groupHeadersNonCompact,
    setGroupHeadersNonCompact,
    stickyGroupHeaders,
    setStickyGroupHeaders,
    showTimeNonCompact,
    setShowTimeNonCompact,
    folderCountModes,
    setFolderCountModes,
    fitWidth,
    setFitWidth,
    closeToTray,
    setCloseToTray,
    windowRoundedCorners,
    setWindowRoundedCorners,
    attachmentPrefetch,
    setAttachmentPrefetch,
    attachmentPrefetchMaxMb,
    setAttachmentPrefetchMaxMb,
    bodyConcurrency,
    setBodyConcurrency,
    bodyPrefetchDays,
    setBodyPrefetchDays,
    saveError
  }
}
