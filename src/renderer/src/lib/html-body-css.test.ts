import { describe, expect, it } from "vitest"
import {
  cleanCss,
  contrastRatio,
  cspFor,
  isRealBoxHeight,
  luminance,
  parseColor,
  stripSizeDecls
} from "./html-body-css"

describe("html-body-css", () => {
  it("parseColor 解析 hex 与 rgb/rgba", () => {
    expect(parseColor("#ffffff")).toEqual([255, 255, 255, 1])
    expect(parseColor("rgb(16, 32, 48)")).toEqual([16, 32, 48, 1])
    expect(parseColor("rgba(0, 0, 0, 0.5)")).toEqual([0, 0, 0, 0.5])
    expect(parseColor("transparent-ish")).toEqual([0, 0, 0, 0])
  })

  it("对比度：黑白 21，同色 1", () => {
    expect(contrastRatio(parseColor("#000000"), parseColor("#ffffff"))).toBeCloseTo(21, 1)
    expect(contrastRatio(parseColor("#777777"), parseColor("#777777"))).toBeCloseTo(1, 5)
    expect(luminance([255, 255, 255, 1])).toBeCloseTo(1, 5)
  })

  it("cleanCss 去掉外部 @import 与非 data: 的 @font-face，保留内嵌字体", () => {
    const css = [
      "@import url(https://evil.test/a.css);",
      "@font-face { font-family: X; src: url(/fonts/x.woff2); }",
      "@font-face { font-family: Y; src: url(data:font/woff2;base64,AAAA); }",
      "body { color: red; }"
    ].join("\n")
    const cleaned = cleanCss(css)
    expect(cleaned).not.toContain("@import")
    expect(cleaned).not.toContain("/fonts/x.woff2")
    expect(cleaned).toContain("data:font/woff2")
    expect(cleaned).toContain("body { color: red; }")
  })

  it("stripSizeDecls 只剥高度声明，保留底色与宽度", () => {
    expect(stripSizeDecls("height: 100% !important; background: #fff; min-height: 20px; width: 600px")).toBe(
      "background: #fff; width: 600px"
    )
  })

  it("isRealBoxHeight 认 px/百分比等合法定高，小于 24px 的 px 视为隐藏块", () => {
    expect(isRealBoxHeight("250px")).toBe(true)
    expect(isRealBoxHeight("100%")).toBe(true)
    expect(isRealBoxHeight("8px")).toBe(false)
    expect(isRealBoxHeight("auto")).toBe(false)
  })

  it("cspFor 拦截远程图片与脚本，放行态只放开图片/字体", () => {
    expect(cspFor(false)).toContain("img-src data:")
    expect(cspFor(false)).not.toContain("img-src *")
    expect(cspFor(true)).toContain("img-src * data:")
    expect(cspFor(true)).toContain("script-src 'none'")
  })
})
