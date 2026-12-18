import { useEffect, useRef } from "react"

/**
 * 快捷键处理器可以返回 `false` 表示「这一层不消费这次按键」：
 * 钩子只在消费时才 preventDefault，避免把原生行为一起吞掉
 * （Ctrl+A 在邮件页签里要退回全选正文、↑↓ 在附件页要能滚动、Enter 在按钮上要能激活）。
 */
export type HotkeyHandler = (event: KeyboardEvent) => boolean | void

export interface HotkeyHandlers {
  [combo: string]: HotkeyHandler
}

export const isTypingTarget = (target: EventTarget | null) => {
  const element = target as HTMLElement | null
  if (!element) return false
  const tag = element.tagName
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || element.isContentEditable
}

/** 原生/交互控件自己会用 Enter 激活，全局 Enter 不要抢（Space 本来就没注册全局处理器）。 */
const isActivatableTarget = (target: EventTarget | null) => {
  const element = target as HTMLElement | null
  if (!element || typeof element.closest !== "function") return false
  return Boolean(
    element.closest(
      'button, a[href], summary, [role="button"], [role="tab"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="switch"], [role="checkbox"]'
    )
  )
}

/** 非模态浮层：菜单 / Select / Popover。打开时只挡列表类快捷键，放行全局命令。 */
const hasOpenMenu = () =>
  Boolean(
    document.querySelector(
      '[data-slot="dropdown-menu-content"]:not([data-closed]), [data-slot="context-menu-content"]:not([data-closed]), [data-slot="select-content"]:not([data-closed]), [data-slot="popover-content"]:not([data-closed])'
    )
  )

/** 模态浮层：Dialog / AlertDialog / Sheet / 附件预览。打开时所有全局快捷键暂停。 */
const hasOpenModal = () =>
  Boolean(
    document.querySelector(
      '[data-slot="dialog-content"]:not([data-closed]), [data-slot="alert-dialog-content"]:not([data-closed]), [data-slot="sheet-content"]:not([data-closed]), [data-slot="attachment-preview"]'
    )
  )

/** 阅读器正文允许选中复制：有非空选区时不要把 Delete/Backspace 当成删信（2026-12-03） */
const hasTextSelection = () => {
  const selection = window.getSelection()
  return Boolean(selection && !selection.isCollapsed && selection.toString().trim())
}

/** 允许按住连发的键：列表导航。其余（Delete / Ctrl+W / S / F / Ctrl+R…）重复触发很危险。 */
export const REPEATABLE_HOTKEYS = new Set(["j", "k", "arrowdown", "arrowup"])

/**
 * 菜单 / Popover 打开时仍然生效的全局命令（PRD 6.5「全局命令不受影响」）。
 * 模态层（Dialog / Sheet / 预览）不在此列：打开时整个钩子照常暂停。
 */
export const GLOBAL_LAYER_COMMANDS = new Set(["ctrl+k", "ctrl+r", "ctrl+,"])

export interface LayerState {
  menu: boolean
  modal: boolean
}

/** 浮层是否应该拦下这个快捷键。抽成纯函数，便于单测。 */
export function layerShouldBlock(combo: string, layers: LayerState): boolean {
  if (layers.modal) return true
  return layers.menu && !GLOBAL_LAYER_COMMANDS.has(combo)
}

export interface HotkeyGuards {
  combo: string
  repeat?: boolean
  composing?: boolean
  defaultPrevented?: boolean
  layerOpen?: boolean
}

/** 纯判断，方便单测：这次 keydown 是否应该被全局钩子忽略。 */
export function shouldIgnoreHotkey(guards: HotkeyGuards): boolean {
  if (guards.defaultPrevented) return true
  if (guards.composing) return true
  if (guards.repeat && !REPEATABLE_HOTKEYS.has(guards.combo)) return true
  if (guards.layerOpen) return true
  return false
}

/** 把 keydown 归一化成 `ctrl+shift+tab` 这种形式；Ctrl 与 Meta 统一成 ctrl。 */
export function normalizeHotkey(event: KeyboardEvent): string {
  const parts: string[] = []
  if (event.ctrlKey || event.metaKey) parts.push("ctrl")
  if (event.altKey) parts.push("alt")
  if (event.shiftKey) parts.push("shift")
  const key = event.key.toLowerCase()
  parts.push(key)
  return parts.join("+")
}

/**
 * 全局快捷键。输入框聚焦时全部失效（PRD 6.5），但 Ctrl/⌘ 组合与 Esc 例外，
 * 否则搜索框里按 Esc 关不掉面板。
 */
export function useHotkeys(handlers: HotkeyHandlers, enabled = true): void {
  const ref = useRef(handlers)
  ref.current = handlers

  useEffect(() => {
    if (!enabled) return
    const onKeyDown = (event: KeyboardEvent) => {
      const combo = normalizeHotkey(event)
      const handler = ref.current[combo]
      if (!handler) return
      if (
        shouldIgnoreHotkey({
          combo,
          repeat: event.repeat,
          composing: event.isComposing,
          defaultPrevented: event.defaultPrevented,
          layerOpen: layerShouldBlock(combo, {
            menu: hasOpenMenu(),
            modal: hasOpenModal()
          })
        })
      ) {
        return
      }
      const typingTarget = isTypingTarget(event.target)
      const typing = typingTarget || hasTextSelection()
      const modifier = event.ctrlKey || event.metaKey
      // Ctrl+A 是「选中整个文件夹」，PRD 6.5 要求无条件生效：只有焦点真在输入框里时才把
      // Ctrl+A 让给浏览器的「全选文本」。页面里存在文字选区（比如刚在阅读器划选过）时
      // 不能再 return —— 那样浏览器会把整页文本选中，看起来就像列表面板失灵（2026-12-07 修）。
      // handler 返回 false（当前不是文件夹页签）时不 preventDefault，邮件页签的 iframe
      // 才能靠 defaultPrevented === false 退回「全选正文」。
      if (combo === "ctrl+a") {
        if (typingTarget) return
        if (handler(event) !== false) event.preventDefault()
        return
      }
      if (typing && !modifier && combo !== "escape") return
      // Enter 交给按钮 / 链接 / 菜单项自己激活；邮件行是 role="option"，不在此列
      if (combo === "enter" && isActivatableTarget(event.target)) return
      const consumed = handler(event) !== false
      // Backspace 即使这一层不消费（附件页/邮件页签）也不要触发窗口的后退导航
      if (consumed || combo === "backspace") event.preventDefault()
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [enabled])
}
