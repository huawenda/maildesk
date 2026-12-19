import { useEffect, useRef } from "react"
import { DownloadSimple, X } from "@phosphor-icons/react"
import { Spinner } from "@/components/ui/spinner"

export interface PreviewState {
  attachment: { id?: string; name: string }
  name: string
  dataUrl: string
}

/**
 * 图片附件内联预览层（modal）：只有「保存 / 关闭」两个按钮，Tab 在层内循环；
 * 打开时先把焦点收进来，Esc 顶层消费（不要让全局 Esc 再去清搜索/多选）。
 */
export function PreviewOverlay({
  preview,
  busy,
  error,
  onSave,
  onClose
}: {
  preview: PreviewState | null
  busy: boolean
  error: string | null
  onSave: () => void
  onClose: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose

  useEffect(() => {
    ref.current?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      if (event.defaultPrevented || event.isComposing) return
      event.preventDefault()
      closeRef.current()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])

  return (
    <div
      ref={ref}
      data-slot="attachment-preview"
      role="dialog"
      aria-modal="true"
      aria-label="图片附件预览"
      tabIndex={-1}
      className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-3 bg-black/85 p-8 outline-none backdrop-blur-sm"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          // 顶层消费：不要让全局 Esc 再去清搜索/多选
          event.preventDefault()
          event.stopPropagation()
          onClose()
          return
        }
        if (event.key !== "Tab") return
        // 预览层只有「保存 / 关闭」两个按钮；Tab 在层内循环，不跑到背后的列表
        const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("button:not([disabled])"))
        if (items.length === 0) {
          event.preventDefault()
          return
        }
        const first = items[0]
        const last = items[items.length - 1]
        const active = document.activeElement
        if (event.shiftKey && (active === first || active === event.currentTarget)) {
          event.preventDefault()
          last.focus()
        } else if (!event.shiftKey && active === last) {
          event.preventDefault()
          first.focus()
        }
      }}
    >
      <div className="max-w-[70vw] truncate text-mac-callout text-white/70">{preview?.name ?? "图片预览"}</div>
      {busy ? <Spinner className="size-6 text-white/70" /> : null}
      {error ? <div className="text-mac-callout text-destructive">{error}</div> : null}
      {preview ? (
        <img
          src={preview.dataUrl}
          alt={preview.name}
          className="max-h-[78vh] max-w-[84vw] rounded-lg shadow-2xl ring-1 ring-white/10"
        />
      ) : null}
      <div className="flex items-center gap-2">
        <button
          disabled={!preview}
          onClick={onSave}
          className="flex h-7 items-center gap-1.5 rounded-md bg-white/10 px-3 text-mac-callout text-white transition-colors hover:bg-white/20 disabled:opacity-50"
        >
          <DownloadSimple className="size-3.5" />
          保存
        </button>
        <button
          onClick={onClose}
          className="flex h-7 items-center gap-1.5 rounded-md bg-white/10 px-3 text-mac-callout text-white transition-colors hover:bg-white/20"
        >
          <X className="size-3.5" />
          关闭
        </button>
      </div>
    </div>
  )
}
