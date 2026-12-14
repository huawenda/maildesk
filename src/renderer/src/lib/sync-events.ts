import type { SyncEvent } from "@shared/types"

/**
 * 事件归属账户：`state` 的 accountId 在 `status` 里，其它事件在顶层。
 * 同步状态页的账户过滤与按账户事件流都用它，别再各写一份。
 */
export function syncEventAccountId(event: SyncEvent): string | undefined {
  if (event.type === "state") return event.status.accountId
  return "accountId" in event ? event.accountId : undefined
}
