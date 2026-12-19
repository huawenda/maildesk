import { reportError } from "@/lib/report-error"
import { ImageBroken } from "@phosphor-icons/react"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { mail } from "@/lib/ipc"
import { isDragging, onDragEnd } from "@/lib/drag-pause"
import { isTypingTarget } from "@/lib/hotkeys"
import { baseCss, cspFor } from "@/lib/html-body-css"
import { prepareHtml } from "@/components/html-body/prepareHtml"
import {
  applyDarkBodyToDocument,
  collapseQuotedHistory,
  neutralizeBrokenImages,
  normalizeDocumentContrast,
  releaseScrollBoxes
} from "@/components/html-body/body-effects"

interface HtmlBodyProps {
  html: string
  /** 正文字号，来自设置（HTML 正文与纯文本共用） */
  fontSize?: number
  /** 设置里的「默认显示远程图片」；不传时按放行处理 */
  remoteImages?: boolean
  /** iframe 里右键时回调页面坐标（正文区右键菜单用） */
  onContextMenu?: (x: number, y: number) => void
  /** 适配宽度：按阅读区宽度把整封邮件等比缩放；关闭时保持原版式 1:1（2026-11-29） */
  fitWidth?: boolean
  /** 石墨主题下对白底 HTML 邮件套深色滤镜（默认关闭，实验性） */
  darkBody?: boolean
  /**
   * 正文档（iframe）拿到焦点时，键盘事件不会冒泡到应用窗口：
   * 「适配宽度」的 F 快捷键需要在这里单独接一次。
   */
  onToggleFitWidth?: () => void
}

export function HtmlBody({
  html,
  fontSize = 14,
  remoteImages,
  onContextMenu,
  fitWidth = false,
  darkBody = false,
  onToggleFitWidth
}: HtmlBodyProps) {
  // 测量回调里要用最新值，不走闭包（handleLoad 只跑一次）
  const fitWidthRef = useRef(fitWidth)
  fitWidthRef.current = fitWidth
  /** 当前缩放比例：右键坐标换算要用 */
  const scaleRef = useRef(1)
  // 用 ref 让 handleLoad 里挂的监听始终拿到最新的回调
  const contextMenuRef = useRef(onContextMenu)
  contextMenuRef.current = onContextMenu
  const toggleFitWidthRef = useRef(onToggleFitWidth)
  toggleFitWidthRef.current = onToggleFitWidth
  const [allowed, setAllowed] = useState(remoteImages ?? true)
  const darkBodyRef = useRef(darkBody)
  darkBodyRef.current = darkBody
  // iframe 按邮件自己的宽度排版，**不缩放、不压宽**；
  // 超出阅读区的部分由阅读区横向滚动条接手（不裁剪、不改版式）
  const [natural, setNatural] = useState<{ width: number; height: number; scale: number } | null>(null)
  const measureRef = useRef<(() => void) | null>(null)
  const frameRef = useRef<HTMLIFrameElement | null>(null)
  const observerRef = useRef<ResizeObserver | null>(null)
  const mutationRef = useRef<MutationObserver | null>(null)

  // 拖动列表分隔线期间冻结测量（模块级标志，不走 props，避免按下时重渲染）：
  // 正文宽度每帧变一次就要整篇重排，大邮件上这是肉眼可见的卡顿。松手后补量一次。
  useEffect(() => onDragEnd(() => measureRef.current?.()), [])

  // 设置变化即时生效：关掉开关后当前这封也会立刻拦截图片
  useEffect(() => {
    if (remoteImages !== undefined) setAllowed(remoteImages)
  }, [remoteImages])

  // 适配宽度开关切换后立刻按新比例重排（不等下一次窗口变化）
  useEffect(() => {
    measureRef.current?.()
  }, [fitWidth])

  const prepared = useMemo(() => prepareHtml(html, allowed), [html, allowed])

  const document_ = useMemo(
    () =>
      `<!doctype html><html${prepared.rootAttrs ? " " + prepared.rootAttrs : ""}>` +
      `<head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${cspFor(allowed)}">` +
      // 应用基线样式在前、邮件自带样式在后：邮件自己的字体/版式/底色优先
      `<style>${baseCss(fontSize)}</style>${prepared.styles ? "\n" + prepared.styles : ""}` +
      // 但 html/body 的高度必须归零，否则邮件 `<style>` 里的 `body { height: 100% !important }`
      // 会盖掉基线样式，body 被钉在 iframe 视口高度、正文只剩首屏（放在邮件样式之后才压得住）
      `<style>html, body { height: auto !important; min-height: 0 !important; max-height: none !important; }</style></head>` +
      `<body${prepared.bodyAttrs ? " " + prepared.bodyAttrs : ""}>${prepared.html}</body></html>`,
    [prepared, fontSize, allowed]
  )

  useEffect(() => {
    observerRef.current?.disconnect()
    observerRef.current = null
    mutationRef.current?.disconnect()
    mutationRef.current = null
    if (measureRef.current) window.removeEventListener("resize", measureRef.current)
    measureRef.current = null
  }, [document_])

  /** 石墨「深色邮件正文」：只压暗浅色背景、边框与文字，图片原样不动（实现见 body-effects）。 */
  const applyDarkBody = useCallback(() => {
    const doc = frameRef.current?.contentDocument
    if (!doc || !darkBodyRef.current) return
    // 和阅读器画布用同一个 --card，避免邮件深底与阅读区浅一档/深一档的拼接缝
    const card = getComputedStyle(document.documentElement).getPropertyValue("--card").trim() || "#1c1e22"
    applyDarkBodyToDocument(doc, card)
  }, [])

  const handleLoad = () => {
    const frame = frameRef.current
    const doc = frame?.contentDocument
    if (!frame || !doc) return

    // iframe 里的右键不会冒泡到父文档：同源（sandbox allow-same-origin）下直接给它的 document 挂监听，
    // 换算成页面坐标交给正文区，打开和列表同一套右键菜单
    doc.addEventListener("contextmenu", (event: MouseEvent) => {
      const handler = contextMenuRef.current
      if (!handler) return
      event.preventDefault()
      const rect = frame.getBoundingClientRect()
      // 适配宽度时 iframe 被等比缩小，内部坐标要乘回缩放比例
      const scale = scaleRef.current
      handler(rect.left + event.clientX * scale, rect.top + event.clientY * scale)
    })

    // iframe 里的按键不会冒泡到父窗口：正文获得焦点时要单独处理
    doc.addEventListener("keydown", (event: KeyboardEvent) => {
      // 输入法组词中的 Enter/Esc、按住不放的重复键、以及邮件自身脚本已消费的键都不要处理
      if (event.defaultPrevented || event.isComposing || event.repeat) return
      const typing = isTypingTarget(event.target)
      // Ctrl/⌘+A：正文里默认会选中整篇邮件，而且键盘事件到不了应用窗口，
      // 列表的「全选」就哑了（2026-12-07 公司机器实测）。这里拦下来，
      // 往宿主窗口补发一次合成 keydown，交给全局快捷键走同一套 selectAll。
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "a" &&
        !typing
      ) {
        event.preventDefault()
        // cancelable 必须显式打开，否则宿主那边 preventDefault 不生效，
        // 也就没法用 defaultPrevented 判断这次按键是否真的被列表全选消费
        const forwarded = new KeyboardEvent("keydown", {
          key: "a",
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          bubbles: true,
          cancelable: true
        })
        window.dispatchEvent(forwarded)
        // 邮件页签里没有列表，全选处理器不会执行（按键没人消费）：退回浏览器默认的「全选正文」，
        // 否则这里就成了一个什么都做不了的死键（2026-12-07 评审）
        if (!forwarded.defaultPrevented) {
          const selection = doc.getSelection()
          if (selection) {
            selection.removeAllRanges()
            const range = doc.createRange()
            range.selectNodeContents(doc.body)
            selection.addRange(range)
          }
        }
        return
      }
      // 正文聚焦时全局命令也别失效：Ctrl+K / Ctrl+R / Ctrl+, / Ctrl+W / Ctrl+Tab
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !typing) {
        const key = event.key.toLowerCase()
        const forward =
          ((key === "k" || key === "r" || key === "," || key === "w") && !event.shiftKey) ||
          key === "tab"
        if (forward) {
          event.preventDefault()
          // 与 Ctrl+A 同一套桥：交给宿主窗口的 useHotkeys 处理
          window.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: event.key,
              ctrlKey: event.ctrlKey,
              metaKey: event.metaKey,
              shiftKey: event.shiftKey,
              bubbles: true,
              cancelable: true
            })
          )
          return
        }
      }
      // Esc：正文里没有需要保留的 Esc 行为，转给宿主清搜索 / 取消多选
      if (
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        event.key === "Escape" &&
        !typing
      ) {
        event.preventDefault()
        window.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
        )
        return
      }
      // 适配宽度 F（2026-12-04）
      if (event.ctrlKey || event.metaKey || event.altKey) return
      if (event.key.toLowerCase() !== "f") return
      if (typing) return
      event.preventDefault()
      toggleFitWidthRef.current?.()
    })

    normalizeDocumentContrast(doc)
    applyDarkBody()

    releaseScrollBoxes(doc)

    // 原版式：只量出邮件自己的宽度与高度，不缩放、不压宽。
    // ⚠️ measure 里**不能改 html/body 的 overflow**：baseCss 把它钉在 hidden，临时改成 visible
    // 再改回来，会让被 ResizeObserver 盯着的文档盒尺寸每帧都变，Chrome 就会刷
    // “ResizeObserver loop completed with undelivered notifications”（用户实测每次开信几万条）。
    // scrollWidth 在 overflow:hidden 下照样返回完整内容宽度，不需要那个切换。
    //
    // ⚠️ 宽度两段式测量（先缩回 pane 量 scrollWidth、再按内容撑开）**每次都会改变 iframe 宽度**，
    // 而 iframe 宽度一变 body 就会触发 ResizeObserver → 再测 → 又缩回 pane……宽度在
    // pane 与 content 之间来回跳，就是 2026-11-26 日志里那波每秒几百条的 RO 循环。
    // 所以宽度只在「阅读区宽度变了 / 显式要求」时重算，其余回调只更新高度。
    let lastPane = -1
    let lastWidth = 0
    let lastScale = 1
    const measureNow = (forceWidth = false) => {
      if (!frame.isConnected || !doc.defaultView) return
      // pane 取 HtmlBody 根 div（宽度由阅读区决定）；iframe 自己的宽度会被下面改写，不能当 pane
      const pane = frame.parentElement?.parentElement?.clientWidth || frame.clientWidth
      if (forceWidth || pane !== lastPane) {
        lastPane = pane
        // 邮件写死的宽度（内联 width / max-width / width 属性）：定宽版式按它排版，流式邮件跟随阅读区
        let design = 0
        doc.querySelectorAll<HTMLElement>("body *").forEach((el) => {
          const attr = /^(\d+(?:\.\d+)?)/.exec((el.getAttribute("width") ?? "").trim())
          const style = /^(\d+(?:\.\d+)?)px$/.exec(el.style.width)
          const maxWidth = /^(\d+(?:\.\d+)?)px$/.exec(el.style.maxWidth)
          const specimen = Number(style?.[1] ?? maxWidth?.[1] ?? attr?.[1] ?? 0)
          if (specimen >= 240 && specimen > design) design = specimen
        })
        // 先按阅读区宽度排一遍：定宽内容会在这里露出真实的内容宽度（scrollWidth）。
        // 必须无条件写回 pane 再量：如果沿用上一次撑宽后的宽度，内容宽度会反过来影响下一次测量
        // （宽 → 内容收缩 → 收窄 → 内容又变宽），就是「ResizeObserver 循环」的经典自激。
        if (frame.style.width !== `${pane}px`) frame.style.width = `${pane}px`
        const laidOut = Math.max(doc.body.scrollWidth, doc.documentElement.scrollWidth)
        if (!design) {
          doc.querySelectorAll<HTMLElement>("body *").forEach((el) => {
            const width = Math.round(el.getBoundingClientRect().width)
            if (width >= 240 && width < laidOut - 2 && width > design) design = width
          })
        }
        // 邮件要多少给多少。弹性邮件跟随阅读区，定宽/超宽内容按内容宽度铺开，
        // 多出来的横向空间交给阅读区滚动条（不缩放、不改版式，也不裁剪）
        const width = Math.max(pane, Math.round(design), laidOut)
        if (width !== pane && frame.style.width !== `${width}px`) frame.style.width = `${width}px`
        lastWidth = width
        // 适配宽度：按「阅读区 / 邮件宽度」整体等比缩小；没溢出或开关关闭时保持 1:1
        lastScale = fitWidthRef.current && width > pane + 1 ? Math.max(0.3, pane / width) : 1
        scaleRef.current = lastScale
      }
      const content = Math.max(doc.body.getBoundingClientRect().height, doc.documentElement.scrollHeight)
      const height = Math.max(80, Math.ceil(content))
      setNatural((prev) =>
        prev && prev.width === lastWidth && prev.height === height && prev.scale === lastScale
          ? prev
          : { width: lastWidth, height, scale: lastScale }
      )
    }

    // 观察回调里会改 iframe 尺寸，合并到下一帧只跑一次，避免一次布局变化触发多轮回调
    let frameRequest = 0
    const measure = (forceWidth = false) => {
      // 拖动分隔线期间冻结：正文宽度每帧都变的话，整封邮件每帧重排一次，卡顿就是这么来的
      if (isDragging()) return
      if (frameRequest) return
      frameRequest = requestAnimationFrame(() => {
        frameRequest = 0
        measureNow(forceWidth)
      })
    }

    neutralizeBrokenImages(doc, () => measure(true))

    collapseQuotedHistory(doc)
    measure()

    // 图片加载、字体替换、窗口缩放都会改变内容高度。
    // ⚠️ 这里**不 observe 邮件文档里的节点**（`doc.body` / `doc.documentElement`）：观察别的文档的
    // 节点时，Chromium 会把这些跨文档的尺寸变化记成「无法投递的通知」，回调又不派发给我们，
    // 于是每帧刷一条 `ResizeObserver loop completed with undelivered notifications`
    // （2026-11-26 实测打开某些邮件后每秒 150+ 条、且我们包的 observer 一次回调都没有）。
    // 内容变化改用 MutationObserver（它没有布局循环语义）+ 图片 load + 字体 ready + 定时补量。
    observerRef.current?.disconnect()
    // RO 回调只更新高度（宽度已经定了）：传 entries 进去会被当成 forceWidth，禁止这样写
    observerRef.current = new ResizeObserver(() => measure())
    observerRef.current.observe(frame)
    // 父容器（正文的 w-full 包装）跟窗口宽度走；iframe 被撑成固定 px 后它自己的盒子不再变化，
    // 只观察 frame 会收不到「窗口变宽」的通知，横向展开状态就永远退不回去（用户实测卡在窄宽度）。
    if (frame.parentElement) observerRef.current.observe(frame.parentElement)

    // 邮件 DOM 变化（展开引用、懒加载插节点等）后补量一次高度
    mutationRef.current?.disconnect()
    mutationRef.current = new MutationObserver(() => measure())
    mutationRef.current.observe(doc.body, {
      childList: true,
      subtree: true,
      attributes: true,
      characterData: true
    })
    // measureRef 给外部（拖动分隔线松手、窗口 resize）用，一律要求重算宽度
    const forceMeasure = () => measure(true)
    measureRef.current = forceMeasure
    window.addEventListener("resize", forceMeasure)
    // 邮件自带 @font-face 与图片解码完成后行高会变，补两次测量兜底（顺带再放开一次滚动框）
    void doc.fonts?.ready.then(() => {
      releaseScrollBoxes(doc)
      measure(true)
    }).catch((error) => reportError("字体测量失败", error, { quiet: true }))
    window.setTimeout(() => {
      releaseScrollBoxes(doc)
      measure(true)
    }, 120)
    window.setTimeout(() => {
      releaseScrollBoxes(doc)
      measure(true)
    }, 600)

    // 链接：页内锚点交给 iframe 自己滚；http(s)、协议相对、mailto、tel 交给系统；
    // 其余（相对路径、file: 等）一律阻止，绝不让邮件把应用导航走。
    const onClick = (event: MouseEvent) => {
      const target = event.target as Element | null
      const anchor = target && typeof target.closest === "function" ? target.closest("a[href]") : null
      if (!anchor) return
      const href = anchor.getAttribute("href") ?? ""
      if (href.startsWith("#")) return
      event.preventDefault()
      const url = /^\/\//.test(href) ? "https:" + href : href
      if (/^(https?:|mailto:|tel:)/i.test(url)) void mail.app.openExternal(url)
    }
    doc.addEventListener("click", onClick)
    doc.addEventListener("auxclick", (event) => {
      const target = event.target as Element | null
      if (target && typeof target.closest === "function" && target.closest("a[href]")) {
        event.preventDefault()
      }
    })
  }

  return (
    <div>
      {prepared.blocked > 0 && !allowed ? (
        <div className="flex items-center gap-2 border-b border-border bg-muted px-3 py-1.5 text-mac-callout text-muted-foreground">
          <ImageBroken className="size-3.5 shrink-0" />
          <span>已拦截 {prepared.blocked} 张远程图片</span>
          <button
            onClick={() => setAllowed(true)}
            className="ml-auto rounded px-1.5 py-0.5 text-mac-callout font-medium text-primary transition-colors hover:bg-primary/10"
          >
            显示图片
          </button>
        </div>
      ) : null}
      {/* 原版式：iframe 按邮件自己的宽度排版，不缩放、不压宽；超宽部分交给阅读区横滚（不裁剪） */}
      <div
        style={
          natural
            ? {
                width: Math.round(natural.width * natural.scale),
                height: Math.ceil(natural.height * natural.scale)
              }
            : undefined
        }
      >
        <iframe
          key={darkBody ? "dark-body" : "body"}
          ref={frameRef}
          title="邮件正文"
          sandbox="allow-same-origin"
          scrolling="no"
          srcDoc={document_}
          onLoad={handleLoad}
          className="block border-0 bg-transparent"
          style={{
            width: natural?.width ?? "100%",
            height: natural?.height ?? 160,
            // 适配宽度：整封邮件等比缩小（transform 不影响布局，外面包一层按缩放后的尺寸占位）
            transform: natural && natural.scale !== 1 ? "scale(" + natural.scale + ")" : undefined,
            transformOrigin: "top left"
          }}
        />
      </div>
    </div>
  )
}
