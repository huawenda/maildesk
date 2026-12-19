import DOMPurify from "dompurify"
import { TRANSPARENT, cleanCss, isRealBoxHeight, stripSizeDecls } from "@/lib/html-body-css"

/**
 * 会被 DOMPurify 整段丢弃的标签：脚本、表单、外链资源一律不要。
 * <style> 保留：绝大多数营销/银行邮件靠它定义表格宽度与字号，丢掉会直接变形；
 * 样式被 iframe 沙箱隔离，只作用于邮件文档，不会影响应用界面。
 */
const FORBID_TAGS = [
  "script",
  "iframe",
  "frame",
  "object",
  "embed",
  "form",
  "input",
  "button",
  "textarea",
  "select",
  "link",
  "meta",
  "base"
]

/** 会外发请求或跳出当前文档的属性一律丢掉（ping 是点击追踪）。 */
const FORBID_ATTR = ["srcset", "ping", "target"]

export interface Prepared {
  html: string
  /** <head> 里的样式块：字体、行高、媒体查询、body 背景大多写在这里 */
  styles: string
  /** <html> 上的呈现性属性（style / bgcolor / background / class / dir / lang） */
  rootAttrs: string
  /** <body> 上的同类属性 + 老式边距属性 */
  bodyAttrs: string
  blocked: number
}

const escapeAttr = (value: string): string =>
  value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;")

const ROOT_ATTRS = ["bgcolor", "background", "style", "class", "dir", "lang"]
const BODY_ATTRS = [...ROOT_ATTRS, "topmargin", "leftmargin", "marginwidth", "marginheight"]

const attrsOf = (element: Element | null, names: string[]): string =>
  names
    .flatMap((name) => {
      const raw = element?.getAttribute(name)
      if (raw === null || raw === undefined) return []
      const value = name === "style" ? stripSizeDecls(raw) : raw
      return value.trim() ? [`${name}="${escapeAttr(value)}"`] : []
    })
    .join(" ")

/**
 * 把邮件自己塞的「固定高度 + overflow」滚动框放开（用户要求：不要在小框里读长正文）。
 * 只处理内联 style，且必须同时写了 overflow；写在 <head> 类选择器里的同类规则不动——
 * 要改就得重写整份 CSS，风险比收益大。高度阈值 24px 是为了避开 preheader 那种 0 高度隐藏块。
 */
function unclipScrollBoxes(root: ParentNode): void {
  root.querySelectorAll<HTMLElement>("[style]").forEach((el) => {
    const inline = el.style
    const overflow = inline.overflowY || inline.overflowX || inline.overflow
    if (!overflow || !/(auto|scroll|hidden)/i.test(overflow)) return
    if (inline.height && inline.height !== "auto" && isRealBoxHeight(inline.height)) inline.height = "auto"
    if (inline.maxHeight && inline.maxHeight !== "none" && isRealBoxHeight(inline.maxHeight)) {
      inline.maxHeight = "none"
    }
  })
}

/** 清洗 + 拦截外链资源：DOMPurify 去脚本，再把 http(s) 图片换成透明占位并计数。 */
export function prepareHtml(raw: string, allowRemote: boolean): Prepared {
  // 必须 WHOLE_DOCUMENT：默认模式只返回 body 内容，<head> 里的 <style> 会被整块丢掉，
  // 字体族 / 字号 / 行高 / 媒体查询 / body 背景全部失效（2026-11-24 实测：457 封里 189 封中招）。
  const clean = DOMPurify.sanitize(raw, { WHOLE_DOCUMENT: true, FORBID_TAGS, FORBID_ATTR })
  const doc = new DOMParser().parseFromString(clean, "text/html")
  let blocked = 0
  // 双保险：DOMPurify 已经按 FORBID_TAGS 清过一遍，这里再显式拔掉可执行的节点与带
  // javascript: 的地址。控制台里那串 `Blocked script execution ... allow-scripts is not set`
  // 就是残留脚本触发的，删干净之后只剩 CSP 兜底、日志也不再刷。
  doc.querySelectorAll("script, iframe, frame, object, embed, link, meta, base").forEach((node) => node.remove())
  doc.querySelectorAll("[href], [src], [action]").forEach((node) => {
    for (const attr of ["href", "src", "action"]) {
      if (/^\s*javascript:/i.test(node.getAttribute(attr) ?? "")) node.removeAttribute(attr)
    }
  })
  doc.querySelectorAll("style").forEach((node) => {
    const css = cleanCss(node.textContent ?? "")
    if (css !== node.textContent) node.textContent = css
  })
  // body 内自带的 <style> 留在原地，只把 head 的样式搬到我们自己的 head 里；
  // 原版式不改任何宽度，超宽由阅读区横滚接手。
  const styles = Array.from(doc.head?.querySelectorAll("style") ?? [])
    .map((node) => {
      const media = node.getAttribute("media")
      return `<style${media ? ` media="${escapeAttr(media)}"` : ""}>${cleanCss(node.textContent ?? "")}</style>`
    })
    .join("\n")
  // 固定高度的小窗放开：正文明明有空间，不该被裁在邮件自己的小框里
  unclipScrollBoxes(doc)
  doc.querySelectorAll("img").forEach((img) => {
    const src = img.getAttribute("src") ?? ""
    // cid: 内嵌图片的二进制不落库，这里先换成占位，避免一整排碎图标
    if (/^cid:/i.test(src)) {
      img.setAttribute("data-cid-src", src)
      img.setAttribute("src", TRANSPARENT)
      if (!img.getAttribute("alt")) img.setAttribute("alt", "内嵌图片")
      return
    }
    if (allowRemote || !/^(https?:)?\/\//i.test(src)) return
    img.setAttribute("data-blocked-src", src)
    img.setAttribute("src", TRANSPARENT)
    if (!img.getAttribute("alt")) img.setAttribute("alt", "已拦截的远程图片")
    blocked += 1
  })
  return {
    html: doc.body.innerHTML,
    styles,
    rootAttrs: attrsOf(doc.documentElement, ROOT_ATTRS),
    bodyAttrs: attrsOf(doc.body, BODY_ATTRS),
    blocked
  }
}
