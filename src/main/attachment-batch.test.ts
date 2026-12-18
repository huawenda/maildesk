import { describe, expect, it, vi } from "vitest"
import type { AttachmentBatchItem, AttachmentBatchState, DownloadTask } from "@shared/types"
import {
  createAttachmentBatchRunner,
  dedupeBatchItems,
  MAX_BATCH_ITEMS,
  type AttachmentBatchDeps
} from "./attachment-batch"

const item = (attachmentId: string): AttachmentBatchItem => ({
  messageId: "m-" + attachmentId,
  attachmentId
})

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function makeDeps(overrides: Partial<AttachmentBatchDeps> = {}) {
  const broadcasts: AttachmentBatchState[] = []
  const deps: AttachmentBatchDeps = {
    download: vi.fn(async () => ({ path: "/tmp/x" })),
    cancelDownload: vi.fn(() => true),
    listDownloads: vi.fn((): DownloadTask[] => []),
    queueDownloads: vi.fn(),
    dequeueDownload: vi.fn(),
    localFile: vi.fn(async () => null),
    isRemovable: vi.fn(() => true),
    copyIntoDirectory: vi.fn(async () => ({ ok: true, path: "/tmp/out" })),
    removeAttachment: vi.fn(async () => ({ ok: true })),
    chooseDirectory: vi.fn(async () => "/tmp/out"),
    pausePrefetch: vi.fn(),
    resumePrefetch: vi.fn(),
    broadcast: vi.fn((state: AttachmentBatchState) => broadcasts.push(state)),
    logWarn: vi.fn(),
    ...overrides
  }
  return { deps, broadcasts }
}

describe("dedupeBatchItems", () => {
  it("按 attachmentId 去重并保持原顺序", () => {
    const result = dedupeBatchItems([item("a"), item("b"), item("a"), item("c")])
    expect(result.map((entry) => entry.attachmentId)).toEqual(["a", "b", "c"])
  })

  it("截断到上限", () => {
    const many = Array.from({ length: MAX_BATCH_ITEMS + 5 }, (_, index) => item("a" + index))
    expect(dedupeBatchItems(many)).toHaveLength(MAX_BATCH_ITEMS)
  })
})

describe("AttachmentBatchRunner", () => {
  it("download：本地已有/不可删/正在传输跳过，成功计 done，失败计 failed", async () => {
    const active: DownloadTask = {
      attachmentId: "c",
      messageId: "m-c",
      filename: "c.bin",
      status: "downloading",
      source: "prefetch",
      loaded: 0,
      total: null,
      startedAt: 0,
      finishedAt: null,
      path: null
    }
    const { deps, broadcasts } = makeDeps({
      localFile: vi.fn(async (messageId: string, id: string) => (id === "a" ? { path: "/tmp/a" } : null)),
      isRemovable: vi.fn((messageId: string) => messageId !== "m-b"),
      listDownloads: vi.fn(() => [active]),
      download: vi.fn(async (messageId: string, id: string) => (id === "e" ? null : { path: "/tmp/" + id }))
    })
    const runner = createAttachmentBatchRunner(deps)
    const summary = await runner.download([item("a"), item("b"), item("c"), item("d"), item("e")])
    expect(summary).toMatchObject({
      kind: "download",
      status: "done",
      total: 5,
      done: 1,
      skipped: 3,
      failed: 1,
      failedIds: ["e"],
      skippedIds: ["a", "b", "c"]
    })
    expect(deps.pausePrefetch).toHaveBeenCalledTimes(1)
    expect(deps.resumePrefetch).toHaveBeenCalledTimes(1)
    expect(broadcasts.at(-1)?.status).toBe("done")
    expect(broadcasts.every((state) => state.total === 5)).toBe(true)
  })

  it("download 任务异常记为 failed 并继续后续项", async () => {
    const { deps, broadcasts } = makeDeps({
      download: vi.fn(async (messageId: string, id: string) => {
        if (id === "b") throw new Error("boom")
        return { path: "/tmp/" + id }
      })
    })
    const runner = createAttachmentBatchRunner(deps)
    const summary = await runner.download([item("a"), item("b"), item("c")])
    expect(summary).toMatchObject({ done: 2, failed: 1, failedIds: ["b"], status: "done" })
    expect(deps.logWarn).toHaveBeenCalled()
    expect(broadcasts.at(-1)?.status).toBe("done")
  })

  it("save：目录选择取消时不启动任务，也不暂停预取", async () => {
    const { deps } = makeDeps({ chooseDirectory: vi.fn(async () => null) })
    const runner = createAttachmentBatchRunner(deps)
    const summary = await runner.save(null, [item("a")])
    expect(summary).toMatchObject({ kind: "save", status: "canceled", total: 0, batchId: null })
    expect(deps.pausePrefetch).not.toHaveBeenCalled()
  })

  it("save：skipped 结果计入 skippedIds，目录传给导出层", async () => {
    const { deps } = makeDeps({
      copyIntoDirectory: vi.fn(async (_m: string, id: string) =>
        id === "a" ? { ok: true, path: "/tmp/a" } : id === "b" ? { ok: false, skipped: true } : { ok: false }
      )
    })
    const runner = createAttachmentBatchRunner(deps)
    const summary = await runner.save(null, [item("a"), item("b"), item("c")])
    expect(summary).toMatchObject({ kind: "save", status: "done", done: 1, skipped: 1, failed: 1, dir: "/tmp/out" })
    expect(deps.copyIntoDirectory).toHaveBeenCalledWith("m-a", "a", "/tmp/out", expect.any(Function))
  })

  it("remove：只处理本地已有且可删的项", async () => {
    const { deps } = makeDeps({
      localFile: vi.fn(async (_m: string, id: string) => (id === "b" ? null : { path: "/tmp/" + id })),
      isRemovable: vi.fn((messageId: string) => messageId !== "m-b"),
      removeAttachment: vi.fn(async (_m: string, id: string) => (id === "c" ? { ok: false, error: "busy" } : { ok: true }))
    })
    const runner = createAttachmentBatchRunner(deps)
    const summary = await runner.remove([item("a"), item("b"), item("c")])
    expect(summary).toMatchObject({ kind: "remove", status: "done", done: 1, skipped: 1, failed: 1 })
    expect(deps.removeAttachment).toHaveBeenCalledTimes(2)
    expect(deps.removeAttachment).not.toHaveBeenCalledWith("m-b", "b")
  })

  it("取消：中断当前项并停止后续项，恢复预取", async () => {
    const gate = deferred<{ path: string } | null>()
    let batchId = ""
    const { deps, broadcasts } = makeDeps({
      download: vi.fn(async (_m: string, id: string) => {
        if (id === "a") return gate.promise
        return { path: "/tmp/" + id }
      }),
      broadcast: vi.fn((state: AttachmentBatchState) => {
        broadcasts.push(state)
        if (state.status === "running" && !batchId) batchId = state.id
      })
    })
    const runner = createAttachmentBatchRunner(deps)
    const pending = runner.download([item("a"), item("b")])
    await vi.waitFor(() => expect(batchId).not.toBe(""))
    expect(runner.cancel("wrong-id")).toBe(false)
    expect(runner.cancel(batchId)).toBe(true)
    expect(runner.cancel(batchId)).toBe(false)
    expect(deps.cancelDownload).toHaveBeenCalledWith("a", { allowPrefetch: true })
    // 取消后当前项返回 null：按 canceled 结束本轮，不再继续 b
    gate.resolve(null)
    const summary = await pending
    expect(summary).toMatchObject({ status: "canceled", total: 2, done: 0, failed: 0 })
    expect(deps.download).toHaveBeenCalledTimes(1)
    expect(deps.resumePrefetch).toHaveBeenCalledTimes(1)
    expect(broadcasts.at(-1)?.status).toBe("canceled")
  })

  it("同一时刻只允许一个批量任务，第二个返回 busy 且不干扰进行中的任务", async () => {
    const gate = deferred<{ path: string } | null>()
    const { deps } = makeDeps({
      download: vi.fn(async () => gate.promise)
    })
    const runner = createAttachmentBatchRunner(deps)
    const first = runner.download([item("a")])
    const second = await runner.download([item("b")])
    expect(second).toMatchObject({
      batchId: null,
      status: "canceled",
      error: "busy: 已有批量任务在进行"
    })
    gate.resolve({ path: "/tmp/a" })
    expect((await first).status).toBe("done")
    expect(deps.pausePrefetch).toHaveBeenCalledTimes(1)
  })
})
