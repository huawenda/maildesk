import { useEffect, type RefObject } from "react"

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/**
 * 嵌套确认层（绝对定位在 Dialog 里的第二层）专用焦点陷阱：
 * 打开时把焦点移进面板，Tab/Shift+Tab 在面板内循环，Esc 只关这一层。
 */
export function useFocusTrap(
  ref: RefObject<HTMLElement | null>,
  active: boolean,
  onEscape?: () => void
) {
  useEffect(() => {
    if (!active) return
    const element = ref.current
    if (!element) return
    const previous = document.activeElement as HTMLElement | null
    const items = () =>
      Array.from(element.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (item) => item.offsetParent !== null
      )
    // 焦点先落在面板本身（tabIndex=-1），不要一打开就描边第一项。
    const hadTabIndex = element.hasAttribute("tabindex")
    if (!hadTabIndex) element.setAttribute("tabindex", "-1")
    element.focus()

    const onKeyDown = (event: KeyboardEvent) => {
      // 输入法组词中的 Esc/Enter 不处理
      if (event.isComposing) return
      if (event.key === "Escape") {
        event.preventDefault()
        event.stopPropagation()
        onEscape?.()
        return
      }
      if (event.key !== "Tab") return
      const list = items()
      if (list.length === 0) return
      const first = list[0]
      const last = list[list.length - 1]
      if (document.activeElement === element) {
        event.preventDefault()
        ;(event.shiftKey ? last : first).focus()
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }

    element.addEventListener("keydown", onKeyDown)
    return () => {
      element.removeEventListener("keydown", onKeyDown)
      if (!hadTabIndex) element.removeAttribute("tabindex")
      previous?.focus()
    }
  }, [ref, active, onEscape])
}
