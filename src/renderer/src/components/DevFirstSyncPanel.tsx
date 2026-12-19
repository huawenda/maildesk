import { useState } from "react"
import type { FirstSyncPhase } from "@shared/types"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import {
  defaultDevFirstSyncOverride,
  setDevFirstSyncOverride,
  useDevFirstSyncOverride,
  type DevFirstSyncOverride
} from "@/lib/dev-first-sync"
import { describeIpcError, mail } from "@/lib/ipc"

const PHASES: { value: FirstSyncPhase; label: string }[] = [
  { value: "connecting", label: "正在连接" },
  { value: "discovering", label: "正在发现文件夹" },
  { value: "inbox", label: "正在下载收件箱" },
  { value: "folders", label: "正在下载其他文件夹" },
  { value: "backfill", label: "补全历史" },
  { value: "ready", label: "已完成" },
  { value: "error", label: "失败" }
]

function NumField({
  label,
  value,
  onChange,
  min = 0
}: {
  label: string
  value: number
  onChange: (value: number) => void
  min?: number
}) {
  return (
    <label className="flex items-center gap-1 text-mac-caption text-muted-foreground">
      <span className="whitespace-nowrap">{label}</span>
      <input
        type="number"
        min={min}
        value={value}
        onChange={(event) => onChange(Math.max(min, Number(event.target.value) || 0))}
        className="h-6 w-16 rounded-md border border-border bg-card px-1.5 text-mac-caption tabular-nums text-foreground outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
      />
    </label>
  )
}

/**
 * 开发模式首次同步工具（仅 DEV 渲染，生产构建不包含）：
 * - 模拟首次同步进度：只覆盖渲染层展示的阶段与计数，不请求主进程；
 * - 重置真实首次同步：保留账户与凭据、文件夹勾选，清空该账户本机邮件/缓存后重新首次同步。
 */
export function DevFirstSyncPanel({
  accountId,
  accountEmail
}: {
  accountId: string
  accountEmail: string
}) {
  const override = useDevFirstSyncOverride()
  const [armed, setArmed] = useState(false)
  const [resetting, setResetting] = useState(false)
  const [note, setNote] = useState<string | null>(null)

  if (!import.meta.env.DEV) return null

  const patch = (next: Partial<DevFirstSyncOverride>) => {
    setDevFirstSyncOverride({ ...(override ?? defaultDevFirstSyncOverride()), ...next })
  }

  const resetReal = async () => {
    setResetting(true)
    setNote(null)
    try {
      const result = await mail.sync.devResetFirstSync(accountId)
      setNote(`已清空 ${result.removedMessages} 封邮件与缓存，正在重新首次同步`)
      setArmed(false)
    } catch (error) {
      setNote("重置失败 · " + describeIpcError(error))
    } finally {
      setResetting(false)
    }
  }

  return (
    <section className="rounded-xl border border-dashed border-primary/40 bg-primary/[0.04] px-4 py-3 text-mac-caption">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold text-primary">DEV · 首次同步工具</span>
        <span className="truncate text-muted-foreground">{accountEmail}</span>
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          {override ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="h-6 rounded-md px-2"
              onClick={() => setDevFirstSyncOverride(null)}
            >
              关闭模拟
            </Button>
          ) : (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="h-6 rounded-md px-2"
              onClick={() => setDevFirstSyncOverride(defaultDevFirstSyncOverride())}
            >
              开启模拟预览
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-6 rounded-md px-2"
            disabled={resetting}
            onClick={() => {
              setArmed(true)
              setNote(null)
            }}
          >
            重置首次同步…
          </Button>
        </div>
      </div>

      {armed ? (
        <div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg bg-destructive/[0.08] px-2.5 py-2 text-destructive">
          <span className="min-w-0 flex-1">
            将清空该账户本机邮件、正文与附件缓存、同步游标并重新走首次同步；账户、凭据、文件夹勾选与归档规则保留。
          </span>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="h-6 rounded-md px-2"
            disabled={resetting}
            onClick={() => setArmed(false)}
          >
            取消
          </Button>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            className="h-6 rounded-md px-2"
            disabled={resetting}
            onClick={() => void resetReal()}
          >
            {resetting ? <Spinner className="size-3" /> : null}
            确认重置
          </Button>
        </div>
      ) : null}

      {override ? (
        <div className="mt-2 flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1 text-muted-foreground">
              <span>阶段</span>
              <select
                value={override.phase}
                onChange={(event) => patch({ phase: event.target.value as FirstSyncPhase })}
                className="h-6 rounded-md border border-border bg-card px-1.5 text-mac-caption text-foreground outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
              >
                {PHASES.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-1 text-muted-foreground">
              <input
                type="checkbox"
                checked={override.paused}
                onChange={(event) => patch({ paused: event.target.checked })}
              />
              已暂停
            </label>
            <label className="flex items-center gap-1 text-muted-foreground">
              <input
                type="checkbox"
                checked={override.error !== null}
                onChange={(event) =>
                  patch({ error: event.target.checked ? "模拟错误：连接超时" : null })
                }
              />
              错误态
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <NumField
              label="文件夹 done"
              value={override.foldersDone}
              onChange={(value) => patch({ foldersDone: value })}
            />
            <NumField
              label="/ total"
              value={override.foldersTotal}
              onChange={(value) => patch({ foldersTotal: value })}
            />
            <NumField
              label="已落库"
              value={override.messagesFetched}
              onChange={(value) => patch({ messagesFetched: value })}
            />
            <NumField
              label="回溯 done"
              value={override.backfillDone}
              onChange={(value) => patch({ backfillDone: value })}
            />
            <NumField
              label="/ total"
              value={override.backfillTotal}
              onChange={(value) => patch({ backfillTotal: value })}
            />
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <NumField
              label="头部 fetched"
              value={override.folderProgress?.fetched ?? 0}
              onChange={(value) =>
                patch({
                  folderProgress: {
                    folder: override.folderProgress?.folder ?? "INBOX",
                    fetched: value,
                    total: override.folderProgress?.total ?? 0
                  }
                })
              }
            />
            <NumField
              label="/ total"
              value={override.folderProgress?.total ?? 0}
              onChange={(value) =>
                patch({
                  folderProgress: value
                    ? {
                        folder: override.folderProgress?.folder ?? "INBOX",
                        fetched: override.folderProgress?.fetched ?? 0,
                        total: value
                      }
                    : null
                })
              }
            />
            <NumField
              label="正文 done"
              value={override.bodies?.done ?? 0}
              onChange={(value) =>
                patch({
                  bodies: { done: value, total: override.bodies?.total ?? 0 }
                })
              }
            />
            <NumField
              label="/ total"
              value={override.bodies?.total ?? 0}
              onChange={(value) =>
                patch({ bodies: value ? { done: override.bodies?.done ?? 0, total: value } : null })
              }
            />
            <NumField
              label="缺正文"
              value={override.missingBody}
              onChange={(value) => patch({ missingBody: value })}
            />
          </div>
        </div>
      ) : null}
      {note ? <div className="mt-1.5 text-muted-foreground">{note}</div> : null}
    </section>
  )
}
