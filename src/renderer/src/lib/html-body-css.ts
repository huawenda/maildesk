/** HtmlBody 的纯样式 / 颜色辅助（不依赖 DOM，可直接进 vitest）。 */

/** 1×1 透明 GIF：拦截远程图片后占位，保留原尺寸以免版式跳动 */
export const TRANSPARENT =
  "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"

/**
 * 邮件文档的 CSP：脚本永远不要；拦截态只允许 data: 图片，`@import`、background url、
 * @font-face 这些「不用 <img> 也能联网」的通道一并堵死。放行态只放开图片与字体。
 */
export const cspFor = (allowRemote: boolean): string =>
  [
    "default-src 'none'",
    `img-src ${allowRemote ? "* data:" : "data:"}`,
    "style-src 'unsafe-inline'",
    `font-src ${allowRemote ? "* data:" : "data:"}`,
    "script-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'"
  ].join("; ")

/**
 * 正文样式：保留邮件原版式，不缩放、不压宽。
 * 页面底色、定宽、字体、图片尺寸全按源邮件；超出阅读区的部分由阅读区横向滚动条接手。
 */
export const baseCss = (fontSize: number): string => `
  html, body { margin: 0; padding: 0; height: auto !important; color-scheme: light; overflow: hidden !important; }
  body { font: ${fontSize}px/1.7 -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif; color: #242424; word-break: break-word; }
  a { color: #1a5fd0; text-decoration: none; }
  a:hover { text-decoration: underline; }
  blockquote { margin: 8px 0; padding-left: 12px; border-left: 2px solid #d8d8d8; color: #6b6b6b; }
  pre { white-space: pre-wrap; font-family: ui-monospace, Consolas, monospace; }
`

const SIZE_DECL = /^(?:height|min-height|max-height)\s*:/i
/** 剥掉内联 style 里的 height / min-height / max-height 声明，其余（底色、宽度、字体）保留。 */
export const stripSizeDecls = (style: string): string =>
  style
    .split(";")
    .map((decl) => decl.trim())
    .filter((decl) => decl && !SIZE_DECL.test(decl))
    .join("; ")

/** 固定高度 + overflow 的容器会被邮件当成「内嵌小窗」：正文明明有空间，却只能在 250px 里滚。 */
const FIXED_LENGTH = /^\d+(?:\.\d+)?(?:px|vh|vw|em|rem|%)?$/
/** 太小的定高多半是「隐藏 preheader 预览文字 / 1px 占位条」的惯用写法，放开会把隐藏文字顶出来 */
export const isRealBoxHeight = (value: string): boolean => {
  if (!FIXED_LENGTH.test(value)) return false
  const px = /^(\d+(?:\.\d+)?)px$/.exec(value)
  return px ? Number(px[1]) >= 24 : true
}

/**
 * 邮件 CSS 里的 `@import` 指向的是外部样式表：CSP 只放行内联样式，它永远加载不了，
 * 只会每打开一次就往控制台打一条 `Loading the stylesheet ... violates CSP`（用户实测刷屏）。
 * 直接删掉声明本身，不改变邮件自己的版式。
 */
export const stripCssImports = (css: string): string =>
  css.replace(/@import[^;{}]*;/gi, "").replace(/@import[^;{}]*$/i, "")

/**
 * `@font-face` 只保留内嵌（`data:`）的字体。
 * 邮件里常见的写法是 `src: url(/fonts/Xxx.woff2)`（相对路径）或远程地址，前者会按 srcdoc 的
 * 父文档解析到 **应用自己的 origin**（dev 下就是 http://localhost:5173），必然 404，
 * Chrome 还会反复重试并打 `Failed to decode downloaded font` / `OTS parsing error`，
 * 同时带来无谓的布局失效与重排（用户实测一封邮件 12 条 OTS 报错）。
 * 删掉后字体族声明仍在，只是回退到系统字体——和现在「加载失败后回退」的结果一样。
 */
export const stripExternalFontFaces = (css: string): string =>
  css.replace(/@font-face\s*\{[^}]*\}/gi, (block) => (/\bsrc\s*:[^;}]*data:/i.test(block) ? block : ""))

export const cleanCss = (css: string): string => stripExternalFontFaces(stripCssImports(css))

export type Rgba = [number, number, number, number]

/** 同时认 hex 与 rgb()/rgba()（--card 是 hex，computed style 是 rgb）。 */
export function parseColor(value: string): Rgba {
  const text = value.trim()
  const hex = text.match(/^#([0-9a-f]{6})$/i)
  if (hex) {
    const n = Number.parseInt(hex[1], 16)
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 1]
  }
  const match = text.match(/rgba?\(([^)]+)\)/)
  if (match) {
    const parts = match[1]
      .split(/[,\s/]+/)
      .filter(Boolean)
      .map(Number)
    return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts[3] ?? 1]
  }
  return [0, 0, 0, 0]
}

export function luminance([r, g, b]: Rgba): number {
  const channel = (value: number) => {
    const c = value / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}

export function contrastRatio(a: Rgba, b: Rgba): number {
  const la = luminance(a)
  const lb = luminance(b)
  const high = Math.max(la, lb)
  const low = Math.min(la, lb)
  return (high + 0.05) / (low + 0.05)
}
