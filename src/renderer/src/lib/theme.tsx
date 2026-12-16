import type { ThemeName } from "@shared/types"
import { reportError } from "@/lib/report-error"

/** 深色组：阅读器跟随主题、可启用「深色邮件正文」；浅色组保持白纸画布。 */
const DARK_THEMES: readonly ThemeName[] = ["graphite", "linear", "raycast", "mono-dark"]

export const isDarkTheme = (theme: ThemeName): boolean => DARK_THEMES.includes(theme)

/**
 * 重构实验期（P1）：设置里只保留「浅色 / 深色」两项，
 * 历史上保存过的雾青/纯白/黑白/Linear/Raycast 等按组回落到 default / graphite。
 */
export const normalizeTheme = (theme: ThemeName): ThemeName =>
  theme === "default" || theme === "graphite" ? theme : isDarkTheme(theme) ? "graphite" : "default"

function toHex(color: string): string {
  const parts = color.match(/\d+(\.\d+)?/g)
  if (!parts || parts.length < 3) return color
  return (
    "#" +
    parts
      .slice(0, 3)
      .map((n) => Math.round(Number(n)).toString(16).padStart(2, "0"))
      .join("")
  )
}

/**
 * 窗口是自绘标题栏，切主题后把 --background / --foreground 推给主进程，
 * 避免缩放或最小化动画时露出异色底。
 */
export function applyChrome(): void {
  const style = getComputedStyle(document.documentElement)
  const background = toHex(style.getPropertyValue("--background").trim())
  const symbol = toHex(style.getPropertyValue("--foreground").trim())
  if (!/^#[0-9a-f]{6}$/i.test(background) || !/^#[0-9a-f]{6}$/i.test(symbol)) return
  void window.mail?.app
    .setChrome({ background, symbol })
    .catch((error) => reportError("同步窗口底色失败", error, { quiet: true }))
}
