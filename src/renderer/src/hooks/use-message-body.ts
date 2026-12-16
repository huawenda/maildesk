import { useCallback, useEffect, useState } from "react"
import type { MailDataSource } from "@/lib/data-source"
import { detailToMessage } from "@/lib/live"
import { describeIpcError } from "@/lib/ipc"
import type { Message } from "@/lib/message"

/** 选中邮件后懒加载正文（PRD 7.6）；没有选中时清空详情与状态。 */
export function useMessageBody({
  dataSource,
  messageId
}: {
  dataSource: MailDataSource
  messageId: string | null
}) {
  const [detail, setDetail] = useState<Message | null>(null)
  /** 正文懒加载状态：避免慢请求/失败时只剩一块无法解释的空白 */
  const [bodyState, setBodyState] = useState<"idle" | "loading" | "ready" | "error">("idle")
  const [bodyError, setBodyError] = useState<string | null>(null)
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    if (!messageId) {
      setDetail(null)
      setBodyState("idle")
      setBodyError(null)
      return
    }
    let cancelled = false
    setBodyState("loading")
    setBodyError(null)
    dataSource
      .getMessageDetail(messageId)
      .then((message) => {
        if (cancelled) return
        if (!message) {
          setDetail(null)
          setBodyState("idle")
          return
        }
        setDetail(detailToMessage(message))
        setBodyState("ready")
      })
      .catch((error) => {
        if (cancelled) return
        setBodyState("error")
        setBodyError(describeIpcError(error))
      })
    return () => {
      cancelled = true
    }
  }, [dataSource, messageId, retry])

  const retryBody = useCallback(() => setRetry((tick) => tick + 1), [])

  return { detail, setDetail, bodyState, bodyError, retryBody }
}
