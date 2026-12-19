import { useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import {
  DEV_ATTACHMENTS_DEFAULT,
  DEV_ATTACHMENTS_MAX,
  DEV_ATTACHMENTS_MIN,
  clampDevAttachmentsTotal,
  defaultDevAttachmentsOverride,
  setDevAttachmentsOverride,
  useDevAttachmentsOverride
} from "@/lib/dev-attachments"

const PRESETS = [200, DEV_ATTACHMENTS_DEFAULT, 300]

function TotalField({
  value,
  onCommit
}: {
  value: number
  onCommit: (value: number) => void
}) {
  const [draft, setDraft] = useState(String(value))

  useEffect(() => {
    setDraft(String(value))
  }, [value])

  const commit = () => {
    const next = clampDevAttachmentsTotal(Number(draft))
    setDraft(String(next))
    if (next !== value) onCommit(next)
  }

  return (
    <input
      type="number"
      min={DEV_ATTACHMENTS_MIN}
      max={DEV_ATTACHMENTS_MAX}
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") commit()
      }}
      className="h-6 w-20 rounded-md border border-border bg-card px-1.5 text-mac-caption tabular-nums text-foreground outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
    />
  )
}

/**
 * 开发模式附件分页工具（仅 DEV 渲染，生产构建不包含）：
 * 模拟 N 条附件（默认 237），只覆盖渲染层列表查询与翻页，不请求主进程、不改数据库。
 */
export function DevAttachmentsPanel() {
  const override = useDevAttachmentsOverride()

  if (!import.meta.env.DEV) return null

  const setTotal = (value: number) => {
    setDevAttachmentsOverride({ total: clampDevAttachmentsTotal(value) })
  }

  return (
    <section className="flex shrink-0 flex-wrap items-center gap-2 border-b border-dashed border-primary/40 bg-primary/[0.04] px-4 py-1.5 text-mac-caption">
      <span className="font-semibold text-primary">DEV · 附件分页模拟</span>
      {override ? (
        <>
          <label className="flex items-center gap-1 text-muted-foreground">
            <span className="whitespace-nowrap">附件总数</span>
            <TotalField value={override.total} onCommit={setTotal} />
          </label>
          <div className="flex items-center gap-0.5">
            {PRESETS.map((preset) => (
              <Button
                key={preset}
                type="button"
                variant="ghost"
                size="sm"
                className="h-6 rounded-md px-2 tabular-nums"
                onClick={() => setTotal(preset)}
              >
                {preset}
              </Button>
            ))}
          </div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="ml-auto h-6 rounded-md px-2"
            onClick={() => setDevAttachmentsOverride(null)}
          >
            关闭模拟
          </Button>
        </>
      ) : (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="ml-auto h-6 rounded-md px-2"
          onClick={() => setDevAttachmentsOverride(defaultDevAttachmentsOverride())}
        >
          开启模拟
        </Button>
      )}
    </section>
  )
}
