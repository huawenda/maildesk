import { useHotkeys, type HotkeyHandlers } from "@/lib/hotkeys"
import { ATTACHMENTS_TAB_ID, SYNC_TAB_ID, type useDocumentTabs } from "@/hooks/use-document-tabs"

export interface AppHotkeysContext {
  activeTabId: string
  tabs: ReturnType<typeof useDocumentTabs>
  selectedId: string | null
  selectedIds: string[]
  markRead: (id: string, read?: boolean) => void
  toggleStar: (id: string) => void
  markAllRead: () => void
  deleteSelected: () => void
  selectAll: () => void
  moveSelection: (delta: number) => void
  toggleFitWidth: () => void
  searchFocus: () => void
  setQuery: (query: string) => void
  setShortcutsOpen: (open: boolean) => void
  runSync: () => void
  setSettingsOpen: (open: boolean) => void
  clearSelection: () => void
  enabled: boolean
}

/** 全局快捷键表（PRD 6.5）：列表类只在文件夹页签生效，全局命令不受影响。 */
export function useAppHotkeys(ctx: AppHotkeysContext): void {
  const ifList = (action: () => void) => (): boolean => {
    if (ctx.activeTabId !== "folder") return false
    action()
    return true
  }

  // Ctrl+Tab / Ctrl+W 管页签：顺序是「当前文件夹 → 各邮件页签 / 附件页签」
  const cycleTab = (offset: number) => {
    const ids = [
      "folder",
      ...ctx.tabs.tabs.map((tab) =>
        tab.kind === "mail"
          ? tab.message.id
          : tab.kind === "attachments"
            ? ATTACHMENTS_TAB_ID
            : SYNC_TAB_ID
      )
    ]
    const index = ids.indexOf(ctx.activeTabId)
    const next = ids[(index + offset + ids.length) % ids.length]
    if (next) ctx.tabs.activate(next)
  }

  const table: HotkeyHandlers = {
    j: ifList(() => ctx.moveSelection(1)),
    arrowdown: ifList(() => ctx.moveSelection(1)),
    k: ifList(() => ctx.moveSelection(-1)),
    arrowup: ifList(() => ctx.moveSelection(-1)),
    enter: ifList(() => ctx.selectedId && ctx.markRead(ctx.selectedId)),
    u: ifList(() => ctx.selectedId && ctx.markRead(ctx.selectedId, false)),
    s: ifList(() => ctx.selectedId && ctx.toggleStar(ctx.selectedId)),
    // 阅读器「适配宽度」：全局开关，阅读器与邮件页签共用（2026-12-04）
    f: () => {
      ctx.toggleFitWidth()
      // 键盘按键会让 Chrome 把当前焦点切到键盘模态，列表容器随即亮出 focus-visible 描边；
      // 适配宽度是阅读动作，不把焦点留在列表上（2026-12-04）
      const active = document.activeElement as HTMLElement | null
      if (active?.closest("[data-maildesk-list]")) active.blur()
    },
    "shift+u": ifList(() => ctx.markAllRead()),
    delete: ifList(() => ctx.deleteSelected()),
    // Ctrl+A 只在已有选中时全选整箱（没有选中时什么也不做，但要吃掉浏览器的「全选文本」）
    "ctrl+a": ifList(() => ctx.selectAll()),
    "/": () => ctx.searchFocus(),
    "?": () => ctx.setShortcutsOpen(true),
    "shift+?": () => ctx.setShortcutsOpen(true),
    "ctrl+k": () => ctx.searchFocus(),
    "ctrl+r": () => ctx.runSync(),
    "ctrl+,": () => ctx.setSettingsOpen(true),
    "ctrl+tab": () => cycleTab(1),
    "ctrl+shift+tab": () => cycleTab(-1),
    "ctrl+w": () => {
      if (ctx.activeTabId === "folder") return
      // 同页签 ×：只关页签，不动文件夹页签的列表选中项
      ctx.tabs.close(ctx.activeTabId)
    },
    // 垃圾箱里 Delete 是永久删除，其余是移到垃圾箱；没有确认弹窗，靠回收站兜底
    backspace: ifList(() => ctx.deleteSelected()),
    escape: () => {
      // Esc 先退出多选，再清搜索 / 关设置（避免多选时按 Esc 只清掉搜索看不出来）
      if (ctx.selectedIds.length > 1) {
        ctx.clearSelection()
        return
      }
      ctx.setQuery("")
      ctx.setSettingsOpen(false)
    }
  }
  useHotkeys(table, ctx.enabled)
}
