import { toast } from "@/components/ui/toast"
import { describeIpcError, mail } from "@/lib/ipc"

/**
 * 渲染层统一的异常上报：先留控制台（dev 可查），需要时再给用户可见的失败提示。
 * 后台刷新类失败用 `quiet`，用户主动操作失败必须可见（toast 带日志入口）。
 */
export function reportError(context: string, error: unknown, options: { quiet?: boolean } = {}): void {
  console.error(`[maildesk] ${context}`, error)
  if (options.quiet) return
  toast.add({
    title: describeIpcError(error),
    type: "error",
    timeout: 6000,
    actionProps: { children: "日志", onClick: () => void mail.app.openLogFolder() }
  })
}
