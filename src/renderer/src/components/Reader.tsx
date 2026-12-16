import { Fragment, useEffect, useMemo, useRef, useState, type UIEvent } from "react"
import { CaretDown, DownloadSimple, FileArchive, FileImage, FileXls, FileText, Files, Envelope, EnvelopeOpen, SidebarSimple, ArrowSquareOut, PushPin, Trash, DotsThree, ArrowsOutLineHorizontal, FolderSimple, Lightning } from "@phosphor-icons/react"
import { Check, Copy, X } from "@phosphor-icons/react"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger
} from "@/components/ui/context-menu"
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Skeleton } from "@/components/ui/skeleton"
import { HtmlBody } from "@/components/HtmlBody"
import { MessageContextMenu } from "@/components/MessageContextMenu"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Spinner } from "@/components/ui/spinner"
import { Tip } from "@/components/ui/tooltip"
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet"
import { ipcErrorMessage, mail } from "@/lib/ipc"
import { summaryToMessage } from "@/lib/live"
import { avatarColor, formatFullTime, formatSize, initials } from "@/lib/format"
import { attachmentDisplayStatus, type AttachmentDisplayStatus } from "@/lib/attachment-status"
import type { Attachment, Message } from "@/lib/message"
import type { AttachmentStateEvent } from "@shared/types"
import { cn } from "@/lib/utils"
import { reportError } from "@/lib/report-error"

const attachmentIcons = {
  image: FileImage,
  pdf: FileText,
  doc: FileText,
  sheet: FileXls,
  zip: FileArchive,
  other: FileText
} as const

const MAX_VISIBLE_ATTACHMENTS = 3

const PREVIEWABLE_EXT = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "avif"])

/** 能内联预览的判断只看 MIME / 扩展名：不能拿列表图标类型（type）当准绳，
 * 否则 application/octet-stream 的压缩包会走到预览接口被服务器拒绝。 */
function isPreviewable(attachment: Attachment): boolean {
  if (attachment.mime?.startsWith("image/")) return true
  const ext = attachment.name.split(".").pop()?.toLowerCase() ?? ""
  return PREVIEWABLE_EXT.has(ext)
}

interface ReaderProps {
  message: Message | null
  /** 当前账户的显示名与地址：收件人是自己且邮件头没写姓名时，用它补上（不编造别人的名字） */
  ownName?: string
  ownEmail?: string
  /** 正文字号（px），来自设置；纯文本与 HTML 正文共用 */
  fontSize: number
  /** 是否默认放行远程图片，来自设置 */
  remoteImages: boolean
  onToggleStar: (id: string) => void
  onToggleUnread: (id: string) => void
  /** 右键菜单里「标为已读 / 未读」「全部标为已读」 */
  onSetRead: (id: string, read: boolean) => void
  onMarkAllRead?: () => void
  /** 右键菜单里「标为垃圾邮件」的目标文件夹 */
  junkFolderId?: string
  /** 垃圾箱里的「复原」 */
  onRestore?: (id: string) => void
  /** 抽屉里点某封邮件时跳过去（App 负责切文件夹、选中、标已读） */
  onNavigate: (message: Message) => void
  /** 「快速移动」子菜单：服务端与本地文件夹；local 用来分组显示 */
  moveTargets: { id: string; label: string; dividerBefore?: boolean; local?: boolean }[]
  onMove: (id: string, folderId: string) => void
  /** 右键「移动到… / 复制到…」：打开目标文件夹弹窗 */
  onRequestTransfer?: (mode: "move" | "copy", ids: string[]) => void
  onDelete: (id: string) => void
  /** 在垃圾箱里是永久删除，其余是「移到垃圾箱」 */
  permanentDelete: boolean
  /** 邮件页签模式（2026-11-27）：正文独占整块画布时放开 900px 版心，按窗口宽度排版 */
  wideBody?: boolean
  /** 适配宽度：宽邮件按阅读区宽度整体等比缩小（默认关闭，保持原版式） */
  fitWidth?: boolean
  onToggleFitWidth?: () => void
  /** 正文懒加载状态：loading / error 时正文区要给出可辨认的反馈 */
  bodyState?: "idle" | "loading" | "ready" | "error"
  bodyError?: string | null
  onRetryBody?: () => void
  /** 石墨主题下对白底 HTML 邮件套深色滤镜 */
  darkBody?: boolean
  /** 切换页签前记住的正文纵向滚动位置（按邮件 id 存在 App 里） */
  initialScrollTop?: number
  /** 正文滚动时上报当前位置，供切回页签时还原 */
  onScrollTopChange?: (id: string, top: number) => void
}

type SaveState = "saving" | "saved" | "error"

export function Reader({
  message,
  ownName,
  ownEmail,
  fontSize,
  remoteImages,
  onToggleStar,
  onToggleUnread,
  onSetRead,
  onMarkAllRead,
  junkFolderId,
  onRestore,
  onNavigate,
  moveTargets,
  onMove,
  onRequestTransfer,
  onDelete,
  permanentDelete,
  wideBody = false,
  fitWidth = false,
  onToggleFitWidth,
  bodyState = "idle",
  bodyError,
  onRetryBody,
  darkBody = false,
  initialScrollTop,
  onScrollTopChange
}: ReaderProps) {
  const bodyRef = useRef<HTMLDivElement>(null)
  const bodyScrollTop = useRef(0)
  // 还原滚动位置时写进去的值：由程序触发的 scroll 事件不要当成用户滚动上报，
  // 否则内容还没长高、scrollTop 被夹成 0 时会把记忆里的位置覆盖掉
  const programmaticScroll = useRef<number | null>(null)
  const handleBodyScroll = (event: UIEvent<HTMLDivElement>) => {
    const element = event.currentTarget
    const programmatic = programmaticScroll.current
    programmaticScroll.current = null
    if (programmatic !== null && Math.abs(element.scrollTop - programmatic) <= 1) return
    // 精确比较：高精度触控板/平滑滚动单次位移可能不到 1px，用阈值会漏掉
    if (element.scrollTop === bodyScrollTop.current) return
    bodyScrollTop.current = element.scrollTop
    // 报给 App 按邮件 id 存起来：切到别的页签再切回来时要还原阅读位置
    onScrollTopChange?.(message?.id ?? "", element.scrollTop)
  }

  /**
   * 切回页签时还原阅读位置（2026-12-04 用户要求）。
   * 正文是异步测量的：挂载时 iframe 高度还停在骨架尺寸，直接写 scrollTop 会被截断。
   * 这里在 1.5s 内逐帧补写，直到内容高度够得上目标值；用户一旦自己滚动就立即停手。
   */
  useEffect(() => {
    const element = bodyRef.current
    const target = initialScrollTop ?? 0
    if (!element || !message || target <= 0) return
    let frame = 0
    let cancelled = false
    const startedAt = performance.now()
    const cancelIfMoved = (event: Event) => {
      // ScrollArea 在内容高度变化时会补发合成 scroll 让组件库重算滚动条，不能当成用户滚动
      if (!event.isTrusted) return
      if (Math.abs(element.scrollTop - target) > 2) cancelled = true
    }
    element.addEventListener("scroll", cancelIfMoved, { passive: true })
    const apply = () => {
      if (cancelled || !element.isConnected) return
      element.scrollTop = target
      programmaticScroll.current = element.scrollTop
      // 内容还没长到目标位置时 scrollTop 会被夹小，下一帧再试
      if (Math.abs(element.scrollTop - target) > 1 && performance.now() - startedAt < 1500) {
        frame = requestAnimationFrame(apply)
      } else {
        bodyScrollTop.current = element.scrollTop
      }
    }
    frame = requestAnimationFrame(apply)
    return () => {
      cancelAnimationFrame(frame)
      element.removeEventListener("scroll", cancelIfMoved)
    }
  }, [message?.id, initialScrollTop, bodyState])
  const [showAllAttachments, setShowAllAttachments] = useState(false)
  // 附件不落库，按附件 id 记录本次会话内的保存状态（已保存的会显示对勾）
  const [saveStates, setSaveStates] = useState<Record<string, SaveState>>({})
  const [saveAllState, setSaveAllState] = useState<SaveState | null>(null)
  // 「该发件人的全部邮件」抽屉
  const [senderOpen, setSenderOpen] = useState(false)
  /** 抽屉当前展示的发件地址：点了同一位发件人的其他邮件时保持展开 */
  const [senderAddress, setSenderAddress] = useState("")
  const [senderBusy, setSenderBusy] = useState(false)
  const [senderMessages, setSenderMessages] = useState<Message[]>([])
  const senderListRef = useRef<HTMLDivElement>(null)
  // 附件下载进度（attachmentId → 0–100）与实时状态；三个入口（chips / 下载浮层 / 附件管理页）同一口径
  const [downloadProgress, setDownloadProgress] = useState<Record<string, number>>({})
  const [transfers, setTransfers] = useState<
    Record<string, { status: AttachmentStateEvent["status"]; source: "manual" | "prefetch"; error?: string }>
  >({})
  // 图片附件内联预览：点开时才回 IMAP 取，不预先下载
  const [preview, setPreview] = useState<{ attachment: Attachment; name: string; dataUrl: string } | null>(null)
  const [previewBusy, setPreviewBusy] = useState(false)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const previewRef = useRef<HTMLDivElement>(null)

  // 只保留当前邮件附件的下载状态：自动预取会为别的邮件不断推事件，全记下来会让
  // transfers / downloadProgress 只增不减（2026-12-07）
  const attachmentIds = useMemo(() => {
    const ids = new Set<string>()
    for (const attachment of message?.attachments ?? []) {
      if (attachment.id) ids.add(attachment.id)
    }
    return ids
  }, [message])
  const attachmentIdsRef = useRef(attachmentIds)
  attachmentIdsRef.current = attachmentIds
  useEffect(() => {
    const keep = attachmentIdsRef.current
    const prune = <T,>(current: Record<string, T>): Record<string, T> => {
      const next: Record<string, T> = {}
      let changed = false
      for (const [id, value] of Object.entries(current)) {
        if (keep.has(id)) next[id] = value
        else changed = true
      }
      return changed ? next : current
    }
    setTransfers((current) => prune(current))
    setDownloadProgress((current) => prune(current))
  }, [message?.id])

  // 订阅主进程的附件下载状态/进度：chips 与附件管理页共用同一套状态
  useEffect(() => {
    const clearProgress = (attachmentId: string) =>
      setDownloadProgress((current) => {
        if (!(attachmentId in current)) return current
        const next = { ...current }
        delete next[attachmentId]
        return next
      })
    const offState = mail.attachments.onState((event) => {
      if (!attachmentIdsRef.current.has(event.attachmentId)) return
      setTransfers((current) => ({
        ...current,
        [event.attachmentId]: { status: event.status, source: event.source, error: event.error }
      }))
      if (
        event.status === "cached" ||
        event.status === "error" ||
        event.status === "canceled" ||
        event.status === "removed"
      ) {
        clearProgress(event.attachmentId)
      }
    })
    const offProgress = mail.attachments.onProgress(({ attachmentId, loaded, total }) => {
      if (!attachmentIdsRef.current.has(attachmentId)) return
      const percent = total && total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : null
      if (percent === null) return
      setDownloadProgress((current) => ({ ...current, [attachmentId]: percent }))
    })
    const applyTasks = (tasks: { attachmentId: string; status: string; source: "manual" | "prefetch"; error?: string }[]) => {
      setTransfers((current) => {
        const next = { ...current }
        for (const task of tasks) {
          if (!attachmentIdsRef.current.has(task.attachmentId)) continue
          if (task.status === "downloading" || task.status === "prefetching") {
            next[task.attachmentId] = {
              status: task.status as "downloading" | "prefetching",
              source: task.source
            }
          } else if (task.status === "done") {
            next[task.attachmentId] = { status: "cached", source: task.source }
          } else if (task.status === "error") {
            next[task.attachmentId] = { status: "error", source: task.source, error: task.error }
          } else {
            delete next[task.attachmentId]
          }
        }
        return next
      })
    }
    const offDownloads = mail.attachments.onDownloads(applyTasks)
    // 打开邮件时可能已经有自动预取在跑：补一次快照，再靠事件增量更新
    void mail.attachments
      .downloads()
      .then(applyTasks)
      .catch((error) => reportError("读取下载任务失败", error, { quiet: true }))
    return () => {
      offState()
      offProgress()
      offDownloads()
    }
  }, [])

  // 抽屉：换一封邮件（尤其换了发件人）时直接收起，避免看到上一位发件人的列表
  useEffect(() => {
    if (!senderOpen) return
    // 切文件夹时 items 还没回来、message 会短暂为 null：这时不要收起，避免抽屉闪一下
    if (!message) return
    // 从抽屉里点同一发件人的另一封邮件时保持展开；换成别人（从列表切换）才收起
    const address = (message.fromEmail ?? "").toLowerCase()
    if (address === senderAddress) return
    setSenderOpen(false)
  }, [message, senderOpen, senderAddress])

  // 抽屉里点开另一封后，把当前这封滚进可视区
  useEffect(() => {
    if (!senderOpen) return
    senderListRef.current
      ?.querySelector<HTMLElement>('[data-current="true"]')
      ?.scrollIntoView({ block: "nearest" })
  }, [message?.id, senderOpen])

  // 浮层只要处于「加载中 / 出错 / 已加载」任一状态就得能关掉：
  // 预览失败时 preview 是 null，只清 preview 会把错误提示永久钉在屏幕上（用户实测卡死）。
  const previewOpen = Boolean(preview || previewBusy || previewError)
  const closePreview = () => {
    setPreview(null)
    setPreviewError(null)
    setPreviewBusy(false)
  }

  useEffect(() => {
    if (!previewOpen) return
    // 预览层是 modal：打开时先把焦点收进来，Tab 才不会跑到背后的列表
    previewRef.current?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      if (event.defaultPrevented || event.isComposing) return
      event.preventDefault()
      closePreview()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [previewOpen])

  function patchSaveState(id: string, state: SaveState | null) {
    setSaveStates((prev) => {
      const next = { ...prev }
      if (state) next[id] = state
      else delete next[id]
      return next
    })
  }

  async function saveAttachment(attachment: Attachment) {
    if (!message || !attachment.id) return
    patchSaveState(attachment.id, "saving")
    try {
      const result = await mail.attachments.save(message.id, attachment.id)
      if (result.saved) {
        patchSaveState(attachment.id, "saved")
      } else {
        // 用户取消不算失败，回到无状态
        patchSaveState(attachment.id, result.error ? "error" : null)
        if (result.error) setSaveAllState(null)
      }
    } catch (error) {
      console.error("save attachment failed", ipcErrorMessage(error))
      patchSaveState(attachment.id, "error")
    }
  }

  /** 左键/右键「打开」：图片走内联预览，其他附件交给系统默认程序 */
  async function openAttachment(attachment: Attachment) {
    if (!message || !attachment.id) return
    if (isPreviewable(attachment)) {
      void openPreview(attachment)
      return
    }
    patchSaveState(attachment.id, "saving")
    try {
      const result = await mail.attachments.open(message.id, attachment.id)
      patchSaveState(attachment.id, result.ok ? null : "error")
      if (!result.ok) console.error("open attachment failed", result.error)
    } catch (error) {
      console.error("open attachment failed", ipcErrorMessage(error))
      patchSaveState(attachment.id, "error")
    }
  }

  async function openPreview(attachment: Attachment) {
    if (!message || !attachment.id) return
    setPreviewBusy(true)
    setPreviewError(null)
    try {
      const result = await mail.attachments.preview(message.id, attachment.id)
      if (result.ok) setPreview({ attachment, name: result.name || attachment.name, dataUrl: result.dataUrl })
      else setPreviewError(result.error)
    } catch (error) {
      setPreviewError(ipcErrorMessage(error))
    } finally {
      setPreviewBusy(false)
    }
  }

  async function saveAllAttachments() {
    if (!message || message.attachments.length === 0) return
    setSaveAllState("saving")
    try {
      const result = await mail.attachments.saveAll(message.id)
      if (result.savedIds.length > 0 || result.failedIds.length > 0) {
        setSaveStates((prev) => {
          const next = { ...prev }
          for (const id of result.savedIds) next[id] = "saved"
          for (const id of result.failedIds) next[id] = "error"
          return next
        })
      }
      if (result.saved > 0) setSaveAllState("saved")
      else if (result.failed > 0) setSaveAllState("error")
      else setSaveAllState(null)
    } catch (error) {
      console.error("save all attachments failed", ipcErrorMessage(error))
      setSaveAllState("error")
    }
  }

  /** 抽屉：按发件地址跨文件夹拉这个人的全部邮件（复用搜索的 from 范围，再按地址精确过滤） */
  async function openSenderDrawer() {
    if (!message) return
    setSenderOpen(true)
    setSenderBusy(true)
    const address = (message.fromEmail || "").toLowerCase()
    setSenderAddress(address)
    try {
      const results = await mail.search.query(message.fromEmail, { scope: "from", limit: 200 })
      setSenderMessages(
        results
          .filter((item) => (item.fromAddr ?? "").toLowerCase() === address)
          .map(summaryToMessage)
      )
    } catch (error) {
      console.error("load sender messages failed", ipcErrorMessage(error))
      setSenderMessages([])
    } finally {
      setSenderBusy(false)
    }
  }

  if (!message) {
    return (
      <section className="flex flex-1 items-center justify-center bg-card text-muted-foreground">
        <Empty className="gap-2 p-0">
          <EmptyMedia className="mb-0">
            <Envelope className="size-10 opacity-40" />
          </EmptyMedia>
          <EmptyHeader>
            <EmptyTitle className="text-mac-body font-normal text-muted-foreground">
              选择一封邮件开始阅读
            </EmptyTitle>
          </EmptyHeader>
        </Empty>
      </section>
    )
  }

  const attachments = showAllAttachments ? message.attachments : message.attachments.slice(0, MAX_VISIBLE_ATTACHMENTS)
  const hiddenCount = message.attachments.length - attachments.length

  return (
    <section className="relative flex min-w-0 flex-1 flex-col bg-card">
      <ContextMenu>
        <ContextMenuTrigger className="flex min-h-0 flex-1 flex-col">
          <ScrollArea
            className="min-h-0 flex-1"
            viewportRef={bodyRef}
            viewportProps={{ onScroll: handleBodyScroll }}
            horizontal
          >
            <article className="flex min-h-full w-full select-text flex-col px-6 pb-4 pt-5">
              <h2 className="text-mac-title-1 font-semibold leading-[30px] tracking-[-0.01em]">
                {message.subject || "（无主题）"}
              </h2>

              {/* 头像与右侧两行（姓名/图标、邮箱/时间）整体垂直居中，不要顶对齐 */}
              <div className="mt-4 flex items-center gap-3">
                <span
                  className="flex size-8 shrink-0 items-center justify-center rounded-full text-mac-callout font-semibold text-white"
                  style={{ backgroundColor: avatarColor(message.fromName || message.fromEmail) }}
                >
                  {initials(message.fromName || message.fromEmail)}
                </span>
                <div className="min-w-0 flex-1">
                  {/* 第一行：发件人姓名 + 操作图标；第二行：邮箱地址 + 时间 */}
                  <div className="flex items-center gap-3">
                    <span className="min-w-0 truncate text-[14px] font-medium">
                      {message.fromName || message.fromEmail}
                    </span>
                    <div className="ml-auto flex shrink-0 items-center gap-0.5">
                      <Tip label={message.starred ? "取消置顶 (S)" : "置顶 (S)"}>
                        <button
                          aria-label={message.starred ? "取消置顶" : "置顶"}
                          aria-pressed={message.starred}
                          onClick={() => onToggleStar(message.id)}
                          className={cn(
                            "flex size-7 items-center justify-center rounded-mac-control transition-colors hover:bg-mac-fill-secondary",
                            message.starred ? "text-mac-accent" : "text-mac-label-secondary hover:text-mac-label"
                          )}
                        >
                          <PushPin
                            className="size-4"
                            weight={message.starred ? "fill" : "regular"}
                          />
                        </button>
                      </Tip>
                      <Tip label="标记未读 (U)">
                        <button
                          aria-label="标记未读"
                          onClick={() => onToggleUnread(message.id)}
                          className="flex size-7 items-center justify-center rounded-mac-control text-mac-label-secondary transition-colors hover:bg-mac-fill-secondary hover:text-mac-label"
                        >
                          {message.unread ? <Envelope className="size-4" /> : <EnvelopeOpen className="size-4" />}
                        </button>
                      </Tip>
                      <Tip label={fitWidth ? "恢复原始宽度" : "适配宽度"}>
                        <button
                          aria-label={fitWidth ? "恢复原始宽度" : "适配宽度"}
                          aria-pressed={fitWidth}
                          onClick={() => onToggleFitWidth?.()}
                          disabled={!onToggleFitWidth}
                          className={cn(
                            "flex size-7 items-center justify-center rounded-mac-control transition-colors hover:bg-mac-fill-secondary disabled:cursor-default",
                            fitWidth ? "text-mac-accent" : "text-mac-label-secondary hover:text-mac-label"
                          )}
                        >
                          <ArrowsOutLineHorizontal className="size-4" />
                        </button>
                      </Tip>
                      <DropdownMenu>
                        <Tip label="更多操作">
                          <DropdownMenuTrigger asChild>
                            <button
                              aria-label="更多操作"
                              className="flex size-7 items-center justify-center rounded-mac-control text-mac-label-secondary transition-colors hover:bg-mac-fill-secondary hover:text-mac-label data-[popup-open]:bg-mac-fill-secondary data-[popup-open]:text-mac-label"
                            >
                              <DotsThree className="size-4" weight="bold" />
                            </button>
                          </DropdownMenuTrigger>
                        </Tip>
                        <DropdownMenuContent align="end" className="w-52">
                          <DropdownMenuItem
                            disabled={message.attachments.length === 0 || saveAllState === "saving"}
                            onSelect={saveAllAttachments}
                          >
                            {saveAllState === "saving" ? (
                              <>
                                <Spinner className="size-3.5" />
                                正在保存附件…
                              </>
                            ) : saveAllState === "saved" ? (
                              <>
                                <Check className="size-3.5 text-success" />
                                附件已保存
                              </>
                            ) : (
                              <>
                                <DownloadSimple className="size-3.5" />
                                保存全部附件
                              </>
                            )}
                          </DropdownMenuItem>
                          {onRequestTransfer ? (
                            <>
                              <DropdownMenuItem onSelect={() => onRequestTransfer("move", [message.id])}>
                                <FolderSimple className="size-3.5" />
                                移动到文件夹…
                              </DropdownMenuItem>
                              <DropdownMenuItem onSelect={() => onRequestTransfer("copy", [message.id])}>
                                <Copy className="size-3.5" />
                                复制到文件夹…
                              </DropdownMenuItem>
                            </>
                          ) : null}
                          <DropdownMenuSub>
                            <DropdownMenuSubTrigger>
                              <Lightning className="size-3.5" />
                              快速移动
                            </DropdownMenuSubTrigger>
                            <DropdownMenuSubContent className="max-h-[60vh] w-56 overflow-y-auto">
                              {moveTargets.length === 0 ? (
                                <DropdownMenuItem disabled>没有其他文件夹</DropdownMenuItem>
                              ) : null}
                              {moveTargets.some((folder) => !folder.local) ? (
                                <DropdownMenuLabel
                                  className="truncate px-2 py-1 text-mac-subheadline font-medium text-muted-foreground"
                                  title={ownEmail}
                                >
                                  {ownEmail || "当前账户"}
                                </DropdownMenuLabel>
                              ) : null}
                              {moveTargets
                                .filter((folder) => !folder.local)
                                .map((folder) => (
                                  <Fragment key={folder.id}>
                                    {folder.dividerBefore ? <DropdownMenuSeparator /> : null}
                                    <DropdownMenuItem onSelect={() => onMove(message.id, folder.id)}>
                                      {folder.label}
                                    </DropdownMenuItem>
                                  </Fragment>
                                ))}
                              {moveTargets.some((folder) => folder.local) ? (
                                <>
                                  <DropdownMenuSeparator />
                                  <DropdownMenuLabel className="flex items-center justify-between px-2 py-1 text-mac-subheadline font-medium text-muted-foreground">
                                    <span>MailDesk</span>
                                    <span className="text-mac-subheadline font-normal">会删服务器副本</span>
                                  </DropdownMenuLabel>
                                  {moveTargets
                                    .filter((folder) => folder.local)
                                    .map((folder) => (
                                      <DropdownMenuItem key={folder.id} onSelect={() => onMove(message.id, folder.id)}>
                                        {folder.label}
                                      </DropdownMenuItem>
                                    ))}
                                </>
                              ) : null}
                            </DropdownMenuSubContent>
                          </DropdownMenuSub>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem onSelect={() => onDelete(message.id)} className="text-destructive">
                            <Trash className="size-3.5" />
                            {permanentDelete ? "永久删除" : "移到已删除"}
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                      <Tip label="查看该发件人的全部邮件">
                        <button
                          aria-label="查看该发件人的全部邮件"
                          onClick={() => void openSenderDrawer()}
                          className={cn(
                            "flex size-7 items-center justify-center rounded-md transition-colors hover:bg-row-hover",
                            senderOpen ? "text-primary" : "text-muted-foreground hover:text-foreground"
                          )}
                        >
                          <SidebarSimple className="size-4" />
                        </button>
                      </Tip>
                    </div>
                  </div>
                  <div className="mt-0.5 flex items-center gap-3">
                    <span className="min-w-0 truncate text-mac-callout text-muted-foreground">
                      {message.fromEmail}
                    </span>
                    <span className="ml-auto shrink-0 text-mac-callout tabular-nums text-muted-foreground">
                      {formatFullTime(message.date)}
                    </span>
                  </div>
                </div>
              </div>

              <Recipients message={message} ownName={ownName} ownEmail={ownEmail} />

              {message.labels.length > 0 || message.attachments.length > 0 ? (
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {message.labels.map((label) => (
                    <span key={label} className="flex h-5 items-center rounded-full bg-primary/15 px-2 text-mac-subheadline text-primary">
                      {label}
                    </span>
                  ))}
                  {attachments.map((attachment) => {
                    const id = attachment.id
                    const transfer = id ? transfers[id] : undefined
                    const removed = transfer?.status === "removed"
                    const active =
                      transfer?.status === "downloading" || transfer?.status === "prefetching"
                    const saved =
                      (id ? saveStates[id] === "saved" : false) ||
                      (!removed && Boolean(attachment.localPath))
                    const status = attachmentDisplayStatus({
                      transferStatus: transfer?.status,
                      saving: Boolean(id && saveStates[id] === "saving"),
                      saved,
                      cached: attachment.cachedAt !== null && !removed
                    })
                    const progress =
                      active || status === "saving"
                        ? id
                          ? downloadProgress[id]
                          : undefined
                        : undefined
                    return (
                      <AttachmentChip
                        key={attachment.id ?? attachment.name}
                        attachment={attachment}
                        status={status}
                        progress={progress}
                        onOpen={() => void openAttachment(attachment)}
                        onSave={() => void saveAttachment(attachment)}
                        onSaveAll={() => void saveAllAttachments()}
                      />
                    )
                  })}
                  {hiddenCount > 0 ? (
                    <button
                      onClick={() => setShowAllAttachments(true)}
                      className="flex h-9 items-center rounded-lg border border-dashed border-border px-3 text-mac-subheadline text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground"
                    >
                      +{hiddenCount} 个附件
                    </button>
                  ) : null}
                </div>
              ) : null}

              {/* 页头（主题/发件人/收件人/附件）与正文之间的分隔线：只包正文，头保持在容器外 */}
              {message.bodyHtml || message.body.length > 0 || bodyState === "loading" || bodyState === "error" ? (
                <div className="mt-4 w-full shrink-0 border-t border-table-line" />
              ) : null}

              {message.bodyHtml ? (
                // 文本优先：正文直接落在画布上，不再套「印刷品」白纸卡片，也不整页缩放。
                // 邮件自己的浅色底/底图仍然保留，深色主题下由 HtmlBody 做一次对比度兜底。
                // 直角矩形容器标出正文范围（用户 2026-11-24，无边框、左右边距由 article 的 px-6 控制）
                <div className={cn("w-full flex-1 pb-5 pt-4", wideBody ? null : "max-w-[900px]")}>
                  <HtmlBody
                    key={message.id}
                    html={message.bodyHtml}
                    fontSize={fontSize}
                    remoteImages={remoteImages}
                    fitWidth={fitWidth}
                    darkBody={darkBody}
                    onToggleFitWidth={onToggleFitWidth}
                    onContextMenu={(x, y) => {
                      // 转成合成事件打到 trigger 上，让 Radix 在鼠标位置打开同一套菜单
                      bodyRef.current?.dispatchEvent(
                        new MouseEvent("contextmenu", {
                          bubbles: true,
                          cancelable: true,
                          button: 2,
                          clientX: x,
                          clientY: y
                        })
                      )
                    }}
                  />
                </div>
              ) : bodyState === "loading" ? (
                <div className="w-full flex-1 pb-5 pt-4" role="status" aria-label="正在读取正文">
                  <div className={cn("space-y-3", wideBody ? null : "max-w-[900px]")}>
                    <Skeleton className="h-3.5 w-2/3" />
                    <Skeleton className="h-3.5 w-full" />
                    <Skeleton className="h-3.5 w-5/6" />
                    <Skeleton className="h-3.5 w-1/2" />
                  </div>
                </div>
              ) : bodyState === "error" ? (
                <div className="w-full flex-1 pb-5 pt-4">
                  <div className={cn("rounded-lg border border-border bg-muted/40 p-4 text-mac-callout leading-relaxed text-muted-foreground", wideBody ? null : "max-w-[900px]")}>
                    <div className="font-medium text-foreground">正文尚未下载</div>
                    <div className="mt-1 break-words">{bodyError || "读取失败，请稍后重试"}</div>
                    {onRetryBody ? (
                      <button
                        type="button"
                        onClick={onRetryBody}
                        className="mt-2.5 h-7 rounded-md border border-border px-2.5 text-mac-callout text-foreground transition-colors hover:bg-accent"
                      >
                        重试
                      </button>
                    ) : null}
                  </div>
                </div>
              ) : (
                // 纯文本没有自带底色，直接落在阅读画布上：卡片在邮件语义里是附件/附属块，
                // 正文套卡片会造成双重内边距，浅色下还会灰叠灰（用户 2026-11-22 反馈）
                <div className={cn("w-full flex-1 pb-5 pt-4", wideBody ? null : "max-w-[900px]")}>
                  <div className="max-w-[76ch] space-y-4 leading-[1.75] text-foreground/90" style={{ fontSize }}>
                    {message.body.map((paragraph, index) => (
                      <PlainBodyBlock key={index} text={paragraph} />
                    ))}
                  </div>
                </div>
              )}
            </article>
          </ScrollArea>
        </ContextMenuTrigger>
        <MessageContextMenu
          message={message}
          onRequestTransfer={(mode) => onRequestTransfer?.(mode, [message.id])}
          junkFolderId={junkFolderId}
          permanentDelete={permanentDelete}
          onSetRead={onSetRead}
          onMarkAllRead={onMarkAllRead}
          onToggleStar={() => onToggleStar(message.id)}
          onMove={onMove}
          onDelete={() => onDelete(message.id)}
          onRestore={onRestore}
        />
      </ContextMenu>

      <Sheet open={senderOpen} onOpenChange={(open) => { if (!open) setSenderOpen(false) }}>
        <SheetContent side="right" className="top-[41px]!">
          <SheetTitle className="sr-only">该发件人的全部邮件</SheetTitle>
          <div className="flex h-14 shrink-0 items-center gap-3 border-b border-mac-grid px-4">
            <span
              className="flex size-7 shrink-0 items-center justify-center rounded-full text-mac-subheadline font-semibold text-white"
              style={{ backgroundColor: avatarColor(message.fromName || message.fromEmail) }}
            >
              {initials(message.fromName || message.fromEmail)}
            </span>
            <div className="min-w-0">
              <div className="truncate text-mac-callout font-medium">
                {message.fromName || message.fromEmail}
              </div>
              <div className="truncate text-mac-subheadline text-mac-label-secondary">{message.fromEmail}</div>
            </div>
            <span className="ml-auto shrink-0 text-mac-subheadline tabular-nums text-mac-label-secondary">
              {senderBusy ? "…" : `${senderMessages.length} 封`}
            </span>
          </div>
          <ScrollArea
            className="min-h-0 flex-1"
            viewportRef={senderListRef}
            viewportClassName="flex flex-col gap-1 p-1.5"
          >
            {senderBusy ? (
              <div className="flex items-center justify-center gap-2 py-8 text-mac-callout text-muted-foreground">
                <Spinner className="size-3.5" /> 正在查找…
              </div>
            ) : senderMessages.length === 0 ? (
              <Empty className="gap-2 p-0 px-3 py-8 text-mac-callout text-muted-foreground">
                <EmptyHeader>
                  <EmptyTitle className="text-mac-callout font-normal text-muted-foreground">
                    没有找到其他邮件
                  </EmptyTitle>
                </EmptyHeader>
              </Empty>
            ) : (
              senderMessages.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  data-current={item.id === message.id ? "true" : undefined}
                  onClick={() => onNavigate(item)}
                  className={cn(
                    "flex w-full flex-col gap-1 rounded-mac-item px-3 py-2 text-left transition-colors",
                    // 当前邮件与列表选中行同一口径：实色 mac-selection + 白字
                    item.id === message.id
                      ? "bg-mac-selection [&_*]:text-white! [&_[data-dot]]:bg-white!"
                      : "hover:bg-row-hover"
                  )}
                >
                  <div className="flex items-center gap-2">
                    {item.unread ? <span data-dot className="size-1.5 shrink-0 rounded-full bg-primary" /> : null}
                    <span
                      className={cn(
                        "truncate text-mac-callout",
                        item.unread ? "font-semibold text-foreground" : "font-medium text-ink-read"
                      )}
                    >
                      {item.subject || "（无主题）"}
                    </span>
                  </div>
                  {/* 抽屉里不再显示正文摘要，改为完整时间（yyyy年M月d日 周X HH:mm）；已读整行压暗一档，与列表一致 */}
                  <div
                    className={cn(
                      "text-mac-subheadline tabular-nums",
                      item.unread ? "text-muted-foreground" : "text-ink-faint"
                    )}
                  >
                    {formatFullTime(item.date)}
                  </div>
                </button>
              ))
            )}
          </ScrollArea>
        </SheetContent>
      </Sheet>

      {previewOpen ? (
        <div
          ref={previewRef}
          data-slot="attachment-preview"
          role="dialog"
          aria-modal="true"
          aria-label="图片附件预览"
          tabIndex={-1}
          className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-3 bg-black/85 p-8 outline-none backdrop-blur-sm"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) closePreview()
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              // 顶层消费：不要让全局 Esc 再去清搜索/多选
              event.preventDefault()
              event.stopPropagation()
              closePreview()
              return
            }
            if (event.key !== "Tab") return
            // 预览层只有「保存 / 关闭」两个按钮；Tab 在层内循环，不跑到背后的列表
            const items = Array.from(
              event.currentTarget.querySelectorAll<HTMLElement>("button:not([disabled])")
            )
            if (items.length === 0) {
              event.preventDefault()
              return
            }
            const first = items[0]
            const last = items[items.length - 1]
            const active = document.activeElement
            if (event.shiftKey && (active === first || active === event.currentTarget)) {
              event.preventDefault()
              last.focus()
            } else if (!event.shiftKey && active === last) {
              event.preventDefault()
              first.focus()
            }
          }}
        >
          <div className="max-w-[70vw] truncate text-mac-callout text-white/70">{preview?.name ?? "图片预览"}</div>
          {previewBusy ? <Spinner className="size-6 text-white/70" /> : null}
          {previewError ? <div className="text-mac-callout text-destructive">{previewError}</div> : null}
          {preview ? (
            <img
              src={preview.dataUrl}
              alt={preview.name}
              className="max-h-[78vh] max-w-[84vw] rounded-lg shadow-2xl ring-1 ring-white/10"
            />
          ) : null}
          <div className="flex items-center gap-2">
            <button
              disabled={!preview}
              onClick={() => preview && void saveAttachment(preview.attachment)}
              className="flex h-7 items-center gap-1.5 rounded-md bg-white/10 px-3 text-mac-callout text-white transition-colors hover:bg-white/20 disabled:opacity-50"
            >
              <DownloadSimple className="size-3.5" />
              保存
            </button>
            <button
              onClick={closePreview}
              className="flex h-7 items-center gap-1.5 rounded-md bg-white/10 px-3 text-mac-callout text-white transition-colors hover:bg-white/20"
            >
              <X className="size-3.5" />
              关闭
            </button>
          </div>
        </div>
      ) : null}
    </section>
  )
}

function AttachmentChip({
  attachment,
  status,
  progress,
  onOpen,
  onSave,
  onSaveAll
}: {
  attachment: Attachment
  status: AttachmentDisplayStatus
  /** 下载/保存百分比（0–100），只在进行中时显示 */
  progress?: number
  onOpen: () => void
  onSave: () => void
  onSaveAll: () => void
}) {
  const Icon = attachmentIcons[attachment.type] ?? FileText
  const savable = Boolean(attachment.id)
  const active = status === "prefetching" || status === "downloading" || status === "saving"
  const done = status === "saved" || status === "cached"
  const failed = status === "error"
  const hint = !savable
    ? "演示数据不可打开"
    : status === "prefetching"
      ? "正在自动下载"
      : status === "downloading" || status === "saving"
        ? "正在下载"
        : status === "cached"
          ? "已下载，双击打开"
          : status === "saved"
            ? "已保存，双击打开"
            : "双击打开"
  // 第二行文案与颜色：下载/保存/已缓存/失败各自给一句状态，剩余空间与大小同款
  const meta =
    status === "prefetching"
      ? progress !== undefined
        ? `自动下载中 ${progress}%`
        : "自动下载中…"
      : status === "downloading"
        ? progress !== undefined
          ? `下载中 ${progress}%`
          : "下载中…"
        : status === "saving"
          ? progress !== undefined
            ? `正在保存 ${progress}%`
            : "正在保存…"
          : status === "cached"
            ? "已下载"
            : status === "saved"
              ? "已保存"
              : failed
                ? "下载失败"
                : formatSize(attachment.size)
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <button
          title={`${attachment.name} · ${formatSize(attachment.size)} · ${hint}`}
          onDoubleClick={savable ? onOpen : undefined}
          onKeyDown={(event) => {
            // 卡片视觉上是「双击打开」，但键盘必须能用 Enter / Space（2026-12-03）
            if (!savable) return
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault()
              onOpen()
            }
          }}
          disabled={!savable || status === "saving" || status === "downloading"}
          className={cn(
            // 附件是「文件卡片」而不是灰胶囊：白底 + 1px 结构线 + 主色淡底图标块，
            // 两行文字（文件名 / 大小·状态），和邮件正文的白画布拉开层次但不抢眼。
            "group relative flex h-9 items-center gap-2 overflow-hidden rounded-mac-control border bg-mac-content py-1 pl-1.5 pr-2.5 text-left transition-colors",
            failed ? "border-mac-red/40" : "border-mac-border",
            savable && "hover:border-mac-accent/40 hover:bg-mac-fill-quaternary",
            !savable && "cursor-default"
          )}
        >
          <span
            className={cn(
              "flex size-6 shrink-0 items-center justify-center rounded-[5px] transition-colors",
              failed
                ? "bg-mac-red/10 text-mac-red"
                : done
                  ? "bg-mac-green/10 text-mac-green"
                  : "bg-mac-accent/10 text-mac-accent",
              savable && !active && "group-hover:bg-mac-accent/15"
            )}
          >
            {active ? (
              progress !== undefined ? (
                <span className="text-mac-caption leading-none tabular-nums">{progress}%</span>
              ) : (
                <Spinner className="size-3.5" />
              )
            ) : done ? (
              <Check className="size-3.5" />
            ) : (
              <Icon className="size-3.5" />
            )}
          </span>
          <span className="flex min-w-0 flex-col">
            <span className="max-w-[220px] truncate text-mac-callout leading-[14px] text-mac-label">
              {attachment.name}
            </span>
            <span
              className={cn(
                "text-mac-subheadline leading-[13px] tabular-nums",
                failed
                  ? "text-mac-red"
                  : done
                    ? "text-mac-green"
                    : active
                      ? "text-mac-accent"
                      : "text-mac-label-secondary"
              )}
            >
              {meta}
            </span>
          </span>
          {active && progress !== undefined ? (
            <span aria-hidden className="absolute inset-x-0 bottom-0 h-[2px] bg-mac-accent/15">
              <span
                className="block h-full bg-mac-accent transition-[width] duration-150 ease-out"
                style={{ width: `${progress}%` }}
              />
            </span>
          ) : null}
        </button>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem disabled={!savable} onSelect={onOpen}>
          <ArrowSquareOut className="size-4" />
          {status === "cached" || status === "saved" ? "打开" : "下载并打开"}
        </ContextMenuItem>
        <ContextMenuItem disabled={!savable} onSelect={onSave}>
          <DownloadSimple className="size-4" />
          保存…
        </ContextMenuItem>
        <ContextMenuItem disabled={!savable} onSelect={onSaveAll}>
          <Files className="size-4" />
          保存全部…
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}

/** 收件人展示用的联系条目：库里的 to/cc 是「姓名 <地址>」字符串。 */
interface Contact {
  name: string
  address: string
  full: string
}

function parseContact(value: string): Contact {
  const match = value.match(/^\s*(.*?)\s*<([^>]+)>\s*$/)
  if (match) {
    return {
      name: match[1].replace(/^["']|["']$/g, "").trim(),
      address: match[2].trim(),
      full: value.trim()
    }
  }
  return { name: "", address: value.trim(), full: value.trim() }
}

const contactLabel = (contact: Contact): string => contact.name || contact.address

/** 折叠态摘要：人少时全列，人多时只给前两位 + 总数，避免几十个地址把头部撑爆。 */
function summarizeContacts(contacts: Contact[], verb: string): string {
  if (contacts.length === 0) return `${verb}：无`
  if (contacts.length <= 3) return `${verb} ${contacts.map(contactLabel).join("、")}`
  return `${verb} ${contacts.slice(0, 2).map(contactLabel).join("、")} 等 ${contacts.length} 人`
}

function ContactSection({ label, contacts }: { label: string; contacts: Contact[] }) {
  const listRef = useRef<HTMLDivElement>(null)
  return (
    <section className="mt-2.5 first:mt-0">
      <div className="mb-1 flex items-baseline gap-1.5">
        <span className="text-mac-subheadline font-medium text-muted-foreground">{label}</span>
        <span className="text-mac-subheadline tabular-nums text-muted-foreground/70">{contacts.length}</span>
      </div>
      <ScrollArea className="max-h-[260px]" viewportRef={listRef}>
        {/* 每行只放一位收件人：姓名与地址同一行，长文本各自省略（title 里给完整值） */}
        <div className="flex flex-col gap-0.5 pb-0.5">
          {contacts.map((contact, index) => (
            <div
              key={`${contact.full}-${index}`}
              title={contact.full}
              className="flex min-w-0 items-baseline gap-2 py-0.5"
            >
              {contact.name ? (
                <>
                  {/* 姓名保持完整、不省略；地址带尖括号，只有超长地址会在括号内省略 */}
                  <span className="shrink-0 whitespace-nowrap text-mac-subheadline leading-[1.4] text-foreground/90">
                    {contact.name}
                  </span>
                  <span className="flex min-w-0 flex-1 items-baseline text-mac-subheadline leading-[1.4] text-muted-foreground">
                    <span className="shrink-0">&lt;</span>
                    <span className="truncate">{contact.address}</span>
                    <span className="shrink-0">&gt;</span>
                  </span>
                </>
              ) : (
                <span className="flex min-w-0 items-baseline text-mac-subheadline leading-[1.4] text-foreground/90">
                  <span className="shrink-0">&lt;</span>
                  <span className="truncate">{contact.address}</span>
                  <span className="shrink-0">&gt;</span>
                </span>
              )}
            </div>
          ))}
        </div>
      </ScrollArea>
    </section>
  )
}

function Recipients({ message, ownName, ownEmail }: { message: Message; ownName?: string; ownEmail?: string }) {
  const [open, setOpen] = useState(false)
  // 邮件头里收件人常常只有地址或只把地址本地部分当姓名写（QQ/腾讯云通知都是这样），
  // 自己是收件人时用账户显示名补上；只补「自己」这一条，别人的姓名保持原样，不猜。
  const isPlaceholderName = (contact: Contact): boolean => {
    const name = contact.name.trim().toLowerCase()
    if (!name) return true
    const address = contact.address.trim().toLowerCase()
    return name === address || name === address.split("@")[0]
  }
  const fillSelf = (contact: Contact): Contact => {
    if (!ownName || !ownEmail) return contact
    if (contact.address.trim().toLowerCase() !== ownEmail.trim().toLowerCase()) return contact
    if (!isPlaceholderName(contact)) return contact
    return { ...contact, name: ownName, full: `${ownName} <${contact.address}>` }
  }
  const to = message.to.map(parseContact).map(fillSelf)
  const cc = message.cc.map(parseContact).map(fillSelf)
  const summary = summarizeContacts(to, "发给") + (cc.length > 0 ? ` · 抄送 ${cc.length} 人` : "")

  return (
    <div className="mt-2 text-mac-callout text-muted-foreground">
      <button
        onClick={() => setOpen((value) => !value)}
        className="flex max-w-full items-center gap-1 rounded transition-colors hover:text-foreground"
        aria-expanded={open}
      >
        <span className="truncate">{summary}</span>
        <CaretDown className={cn("size-3 shrink-0 transition-transform", open && "rotate-180")} />
      </button>
      {open ? (
        <div className="mt-1.5 rounded-lg bg-muted/50 px-2.5 py-2">
          <div className="flex items-baseline gap-1.5">
            <span className="shrink-0 text-mac-subheadline font-medium text-muted-foreground">发件人</span>
            <span className="min-w-0 truncate text-mac-subheadline text-foreground/90">
              {message.fromName || message.fromEmail}
            </span>
            <span className="min-w-0 truncate text-mac-subheadline text-muted-foreground">
              &lt;{message.fromEmail}&gt;
            </span>
          </div>
          <ContactSection label="收件人" contacts={to} />
          {cc.length > 0 ? <ContactSection label="抄送" contacts={cc} /> : null}
        </div>
      ) : null}
    </div>
  )
}

/** 纯文本块：整块都以 `>` 开头时按引用渲染（左侧竖线 + 次要文字），其余保留原始换行与缩进。 */
function PlainBodyBlock({ text }: { text: string }) {
  const lines = text.split("\n")
  const isQuote = lines.length > 0 && lines.every((line) => line.trimStart().startsWith(">"))
  if (isQuote) {
    const quote = lines.map((line) => line.replace(/^\s*>\s?/, "")).join("\n")
    return (
      <blockquote className="border-l-2 border-border pl-3 text-muted-foreground">
        <span className="whitespace-pre-wrap break-words">{quote}</span>
      </blockquote>
    )
  }
  return <p className="whitespace-pre-wrap break-words">{text}</p>
}
