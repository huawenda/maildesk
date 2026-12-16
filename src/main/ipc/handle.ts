import { ipcMain, type IpcMainInvokeEvent } from "electron"
import type { ZodType } from "zod"
import { CH } from "@shared/channels"
import {
  INVOKE,
  type InvokeKey,
  type InvokePayload,
  type InvokeResult
} from "@shared/contract"
import { ipcError } from "@shared/errors"

/**
 * 注册一个 invoke handler：按契约里的 payload schema 先校验，失败统一抛 `bad-request`，
 * 并把返回值约束到 `InvokeResults[K]`。调用处只写业务逻辑，不再重复 parse。
 */
export function handle<K extends InvokeKey>(
  key: K,
  fn: (payload: InvokePayload<K>, event: IpcMainInvokeEvent) => InvokeResult<K> | Promise<InvokeResult<K>>
): void {
  const schema = INVOKE[key].payload as ZodType<InvokePayload<K>>
  ipcMain.handle(CH[key], (event, raw: unknown) => {
    const result = schema.safeParse(raw)
    if (!result.success) {
      throw ipcError("bad-request", result.error.issues.map((issue) => issue.message).join("; "))
    }
    return fn(result.data, event)
  })
}
