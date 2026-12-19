import { useEffect, useMemo, useRef, useState, type UIEvent } from "react"
import { Envelope } from "@phosphor-icons/react"
import {
  ContextMenu,
  ContextMenuTrigger
} from "@/components/ui/context-menu"
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Skeleton } from "@/components/ui/skeleton"
import { HtmlBody } from "@/components/HtmlBody"
import { MessageContextMenu } from "@/components/MessageContextMenu"
import { ScrollArea } from "@/components/ui/scroll-area"
import { AttachmentChips, type ReaderTransfer } from "@/components/reader/AttachmentChips"
import { PlainBodyBlock } from "@/components/reader/PlainBodyBlock"
import { PreviewOverlay } from "@/components/reader/PreviewOverlay"
import { ReaderHeader } from "@/components/reader/ReaderHeader"
import { SenderDrawer } from "@/components/reader/SenderDrawer"
import { ipcErrorMessage, mail } from "@/lib/ipc"
import { summaryToMessage } from "@/lib/live"
import { isPreviewableAttachment, type SaveState } from "@/lib/reader"
import type { Attachment, Message } from "@/lib/message"
import { cn } from "@/lib/utils"
import { reportError } from "@/lib/report-error"

const MAX_VISIBLE_ATTACHMENTS = 3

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
  // 附件下载进度（attachmentId → 0–100）与实时状态；三个入口（chips / 下载浮层 / 附件管理页）同一口径
  const [downloadProgress, setDownloadProgress] = useState<Record<string, number>>({})
  const [transfers, setTransfers] = useState<Record<string, ReaderTransfer>>({})
  // 图片附件内联预览：点开时才回 IMAP 取，不预先下载
  const [preview, setPreview] = useState<{ attachment: Attachment; name: string; dataUrl: string } | null>(null)
  const [previewBusy, setPreviewBusy] = useState(false)
  const [previewError, setPreviewError] = useState<string | null>(null)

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

  // 浮层只要处于「加载中 / 出错 / 已加载」任一状态就得能关掉：
  // 预览失败时 preview 是 null，只清 preview 会把错误提示永久钉在屏幕上（用户实测卡死）。
  const previewOpen = Boolean(preview || previewBusy || previewError)
  const closePreview = () => {
    setPreview(null)
    setPreviewError(null)
    setPreviewBusy(false)
  }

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
    if (isPreviewableAttachment(attachment)) {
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
              <ReaderHeader
                message={message}
                ownName={ownName}
                ownEmail={ownEmail}
                fitWidth={fitWidth}
                saveAllState={saveAllState}
                senderOpen={senderOpen}
                moveTargets={moveTargets}
                permanentDelete={permanentDelete}
                onToggleStar={() => onToggleStar(message.id)}
                onToggleUnread={() => onToggleUnread(message.id)}
                onToggleFitWidth={onToggleFitWidth}
                onSaveAllAttachments={() => void saveAllAttachments()}
                onRequestTransfer={onRequestTransfer}
                onMove={onMove}
                onDelete={() => onDelete(message.id)}
                onOpenSenderDrawer={() => void openSenderDrawer()}
              />

              {message.labels.length > 0 || message.attachments.length > 0 ? (
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {message.labels.map((label) => (
                    <span key={label} className="flex h-5 items-center rounded-full bg-primary/15 px-2 text-mac-subheadline text-primary">
                      {label}
                    </span>
                  ))}
                  <AttachmentChips
                    attachments={attachments}
                    hiddenCount={hiddenCount}
                    transfers={transfers}
                    saveStates={saveStates}
                    downloadProgress={downloadProgress}
                    onShowAll={() => setShowAllAttachments(true)}
                    onOpen={(attachment) => void openAttachment(attachment)}
                    onSave={(attachment) => void saveAttachment(attachment)}
                    onSaveAll={() => void saveAllAttachments()}
                  />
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

      <SenderDrawer
        open={senderOpen}
        fromName={message.fromName}
        fromEmail={message.fromEmail}
        busy={senderBusy}
        messages={senderMessages}
        currentMessageId={message.id}
        onOpenChange={(open) => {
          if (!open) setSenderOpen(false)
        }}
        onNavigate={onNavigate}
      />

      {previewOpen ? (
        <PreviewOverlay
          preview={preview}
          busy={previewBusy}
          error={previewError}
          onSave={() => {
            if (preview) void saveAttachment(preview.attachment)
          }}
          onClose={closePreview}
        />
      ) : null}
    </section>
  )
}
