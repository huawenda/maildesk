import { contrastRatio, luminance, parseColor, type Rgba } from "@/lib/html-body-css"

/** 常见客户端的引用容器：Gmail / Outlook / Yahoo / 标准 blockquote。 */
const QUOTE_SELECTOR = "blockquote, .gmail_quote, #divRplyFwdMsg, .yahoo_quoted"

/**
 * 石墨「深色邮件正文」：只压暗浅色背景、边框与文字，图片原样不动。
 * 不做整页反色，所以照片/插画不会偏色；白色背景图保持白色，叠在上面的文字仍用深色。
 */
export function applyDarkBodyToDocument(doc: Document, card: string): void {
  // iframe 的默认画布是白色；先铺成画布色，透明区域和未设底色的表格才会跟着变暗。
  // 邮件自己写了白底/浅底时，下面第一遍会继续覆盖；背景图保持原样。
  doc.documentElement.style.setProperty("background-color", card, "important")
  const inMedia = (el: HTMLElement) => Boolean(el.closest("img, picture, video, canvas, svg"))
  const effectiveBg = (el: HTMLElement): Rgba => {
    let node: HTMLElement | null = el
    while (node) {
      const style = getComputedStyle(node)
      // 背景图不压暗：图片按原样显示，文字按图片的亮度取色
      if (style.backgroundImage && style.backgroundImage !== "none") return [255, 255, 255, 1]
      const color = parseColor(style.backgroundColor)
      if (color[3] > 0.5) return color
      node = node.parentElement
    }
    return [255, 255, 255, 1]
  }

  const nodes = Array.from(doc.querySelectorAll<HTMLElement>("body, body *"))
  for (const el of nodes) {
    if (inMedia(el)) continue
    const style = getComputedStyle(el)
    const hasImage = Boolean(style.backgroundImage && style.backgroundImage !== "none")
    const background = parseColor(style.backgroundColor)
    if (!hasImage && background[3] > 0.5 && luminance(background) > 0.55) {
      el.style.setProperty("background-color", card, "important")
    }
    for (const side of ["top", "right", "bottom", "left"] as const) {
      if (Number.parseFloat(style.getPropertyValue(`border-${side}-width`)) <= 0) continue
      const border = parseColor(style.getPropertyValue(`border-${side}-color`))
      if (border[3] > 0.5 && luminance(border) > 0.6) {
        el.style.setProperty(`border-${side}-color`, "#3a3d42", "important")
      }
    }
  }

  const hasDirectText = (el: HTMLElement) =>
    Array.from(el.childNodes).some(
      (node) => node.nodeType === Node.TEXT_NODE && (node.textContent ?? "").trim().length > 0
    )
  for (const el of nodes) {
    if (inMedia(el) || el.tagName === "A" || !hasDirectText(el)) continue
    const background = effectiveBg(el)
    el.style.setProperty("color", luminance(background) < 0.45 ? "#e6e6e6" : "#242424", "important")
  }
  doc.querySelectorAll<HTMLAnchorElement>("a").forEach((anchor) => {
    anchor.style.setProperty(
      "color",
      luminance(effectiveBg(anchor)) < 0.45 ? "#8fb0ff" : "#1a5fd0",
      "important"
    )
  })
}

/**
 * 字体与源邮件一致：不改字号、字重、字体族，只处理「深字压深底 / 白字压白底」这种
 * 看不清的极端情况（见下方对比度兜底）。
 * iframe 文档的默认画布是白色（即使 html/body 透明），对比度兜底按白底算；
 * 邮件自己写了底色时，下面会沿祖先链取到真实底色。
 */
export function normalizeDocumentContrast(doc: Document): void {
  const fallbackCanvas: Rgba = [255, 255, 255, 1]
  const page: Rgba = fallbackCanvas
  const nodes = doc.querySelectorAll<HTMLElement>("body, body *")
  for (const el of nodes) {
    const directText = Array.from(el.childNodes).some(
      (node) => node.nodeType === Node.TEXT_NODE && (node.textContent ?? "").trim().length > 0
    )
    if (!directText) continue
    const style = getComputedStyle(el)

    // 有效背景：往上找第一个真正有底色的祖先。遇到邮件自带的版式底图就直接放弃改色，
    // 那种情况颜色是按底图设计的，强行反转会把文字变成看不见的浅色。
    let node: HTMLElement | null = el
    let background: Rgba | null = null
    while (node) {
      const computed = getComputedStyle(node)
      if (computed.backgroundImage && computed.backgroundImage !== "none") {
        background = null
        node = null
        break
      }
      const color = parseColor(computed.backgroundColor)
      if (color[3] > 0.05) {
        background = color
        break
      }
      node = node.parentElement
    }
    if (node === null) continue
    const background_ = background ?? page
    if (contrastRatio(parseColor(style.color), background_) < 3) {
      el.style.color = luminance(background_) > 0.45 ? "#242424" : "#E8E8E8"
    }
  }
}

/**
 * 邮件自己塞的「固定高度 + overflow」小窗：正文明明有空间却要在一个 250px 的框里滚。
 * 运行时按计算样式判断（类选择器、带 !important 的规则都能覆盖到），用 !important 放开；
 * 高度 < 24px 的多是 preheader 隐藏块，跳过。
 */
export function releaseScrollBoxes(doc: Document): void {
  doc.querySelectorAll<HTMLElement>("body *").forEach((el) => {
    if (el.dataset.maildeskUnclipped === "1") return
    const style = getComputedStyle(el)
    if (!/^(auto|scroll|hidden)$/.test(style.overflowY)) return
    if (el.getBoundingClientRect().height < 24) return
    if (el.scrollHeight <= el.clientHeight + 4) return
    el.style.setProperty("height", "auto", "important")
    el.style.setProperty("max-height", "none", "important")
    el.dataset.maildeskUnclipped = "1"
  })
}

/** 长线程的引用历史先折起来：Gmail / Outlook / Yahoo / blockquote 四类容器。 */
export function collapseQuotedHistory(doc: Document): void {
  doc.querySelectorAll<HTMLElement>(QUOTE_SELECTOR).forEach((node) => {
    if (node.dataset.maildeskQuoted) return
    // 只处理最外层，嵌在别的引用里的不再重复折叠
    if (node.parentElement?.closest(QUOTE_SELECTOR)) return
    const text = node.textContent ?? ""
    if (node.getBoundingClientRect().height < 260 && text.trim().length < 500) return
    node.dataset.maildeskQuoted = "1"
    const label = `显示引用内容（${text.trim().length} 字）`
    const toggle = doc.createElement("div")
    toggle.setAttribute("role", "button")
    toggle.textContent = label
    toggle.style.cssText =
      "margin:12px 0;padding:6px 10px;border:1px solid " +
      "#d8d8d8" +
      ";border-radius:8px;background:" +
      "#f7f7f7" +
      ";color:" +
      "#5f5f5f" +
      ";font:12px/1.5 -apple-system,'Segoe UI','Microsoft YaHei',sans-serif;cursor:pointer;user-select:none;"
    node.style.display = "none"
    toggle.addEventListener("click", () => {
      const hidden = node.style.display === "none"
      node.style.display = hidden ? "" : "none"
      toggle.textContent = hidden ? "收起引用内容" : label
    })
    node.parentNode?.insertBefore(toggle, node)
  })
}

/**
 * 失效图片：Chrome 默认画碎图图标，原邮件（QQ 等）走图片代理 + 直接隐藏。
 * 追踪像素（0×0 / 1×1）直接移除；有正常声明尺寸的失败图保留尺寸换成浅灰占位。
 */
export function neutralizeBrokenImages(doc: Document, onMeasure: () => void): void {
  const neutralize = (img: HTMLImageElement) => {
    const w = Number(img.getAttribute("width") ?? 0)
    const h = Number(img.getAttribute("height") ?? 0)
    if (w <= 2 && h <= 2) {
      img.remove()
      return
    }
    const box = doc.createElement("div")
    box.textContent = "图片加载失败"
    box.style.cssText =
      `display:flex;align-items:center;justify-content:center;` +
      `width:${w}px;height:${h}px;max-width:100%;box-sizing:border-box;` +
      "background:#f2f2f2;border-radius:6px;color:#8a8a8a;font-size:12px;"
    img.replaceWith(box)
  }
  doc.querySelectorAll("img").forEach((img) => {
    if (img.complete) {
      if (img.getAttribute("src") && img.naturalWidth === 0) neutralize(img)
      return
    }
    img.addEventListener("error", () => neutralize(img), { once: true })
    // 图片解码后可能比当前 iframe 更宽（远程图/内嵌大图）：重算一次宽度，
    // 否则宽度只按初始内容定死，宽图会被 iframe 的 overflow:hidden 裁掉
    img.addEventListener("load", () => onMeasure(), { once: true })
  })
}
