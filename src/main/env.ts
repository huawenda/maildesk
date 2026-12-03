/**
 * 是否处于开发运行（`electron .` 启动）。
 *
 * Electron 45 里 `app.isPackaged` 在 dev 下也会返回 true（`process.defaultApp` 仍是 true），
 * 直接用它判断会把开发实例当成打包版：托盘图标走 `process.resourcesPath` 拼重路径、
 * DevTools 与安全警告开关也全被关掉。dev 判定统一用 `process.defaultApp`。
 */
export const isDev = process.defaultApp === true
