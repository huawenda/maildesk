import { webDarkTheme, webLightTheme, type Theme } from "@fluentui/react-components"

export type ExperimentThemeMode = "light" | "dark"

export const EXPERIMENT_THEME_KEY = "maildesk.experiment.theme"

/** 第一阶段只用 Fluent 默认主题（默认品牌蓝），不做自定义 ramp。 */
export const experimentThemes: Record<ExperimentThemeMode, Theme> = {
  light: webLightTheme,
  dark: webDarkTheme
}

export function readThemeMode(): ExperimentThemeMode {
  const stored = window.localStorage.getItem(EXPERIMENT_THEME_KEY)
  return stored === "dark" ? "dark" : "light"
}
