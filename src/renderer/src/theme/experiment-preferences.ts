/** 实验分支的本地偏好：只存布尔开关，不做真实设置同步。 */

export const EXPERIMENT_SIDEBAR_COLLAPSED_KEY = "maildesk.experiment.sidebarCollapsed"
export const EXPERIMENT_FIT_WIDTH_KEY = "maildesk.experiment.fitWidth"

export function readBoolean(key: string): boolean {
  return window.localStorage.getItem(key) === "1"
}

export function writeBoolean(key: string, value: boolean): void {
  window.localStorage.setItem(key, value ? "1" : "0")
}
