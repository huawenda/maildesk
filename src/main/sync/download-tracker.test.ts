import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { AttachmentStateEvent, DownloadTask } from "@shared/types"
import { DownloadTracker } from "./download-tracker"

const startEvent = (id: string, source: "manual" | "prefetch" = "prefetch"): AttachmentStateEvent => ({
  attachmentId: id,
  messageId: "m-" + id,
  status: source === "prefetch" ? "prefetching" : "downloading",
  source
})

describe("DownloadTracker", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(1_000))
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  function makeTracker() {
    const emissions: DownloadTask[][] = []
    const tracker = new DownloadTracker({
      filenameOf: (id) => (id === "a1" ? "合同.pdf" : null),
      throttleMs: 200
    })
    tracker.setEmitter((tasks) => emissions.push(tasks.map((task) => ({ ...task }))))
    return { tracker, emissions }
  }

  it("recordState 开始下载时建任务并立即广播，缺文件名退回「附件」", () => {
    const { tracker, emissions } = makeTracker()
    tracker.recordState(startEvent("a1"))
    tracker.recordState(startEvent("a2"))
    expect(emissions).toHaveLength(2)
    expect(emissions[0][0]).toMatchObject({
      attachmentId: "a1",
      messageId: "m-a1",
      filename: "合同.pdf",
      status: "prefetching",
      source: "prefetch",
      loaded: 0
    })
    expect(emissions[1].find((task) => task.attachmentId === "a2")?.filename).toBe("附件")
  })

  it("recordState 结束（cached/error/canceled/removed）时移除任务", () => {
    const { tracker, emissions } = makeTracker()
    tracker.recordState(startEvent("a1"))
    tracker.recordState({ attachmentId: "a1", messageId: "m-a1", status: "cached", source: "prefetch" })
    expect(tracker.list()).toEqual([])
    expect(emissions).toHaveLength(2)
  })

  it("已结束的任务重新开始时重置进度与路径", () => {
    const { tracker } = makeTracker()
    tracker.recordState(startEvent("a1", "manual"))
    tracker.beginManual("m-a1", "a1")
    tracker.recordPath("a1", "/tmp/a.pdf")
    // 重新开始：沿用历史记录行，但清掉上一轮进度/路径
    tracker.recordState(startEvent("a1", "manual"))
    const task = tracker.get("a1")
    expect(task).toMatchObject({ status: "downloading", loaded: 0, path: null, finishedAt: null })
  })

  it("recordProgress 更新进度并按 200ms 节流广播，缺任务时忽略", () => {
    const { tracker, emissions } = makeTracker()
    tracker.recordState(startEvent("a1"))
    expect(emissions).toHaveLength(1)
    tracker.recordProgress({ attachmentId: "a1", loaded: 10, total: 100 })
    tracker.recordProgress({ attachmentId: "a1", loaded: 20, total: 100 })
    expect(emissions).toHaveLength(1)
    expect(tracker.get("a1")?.loaded).toBe(20)
    vi.advanceTimersByTime(200)
    expect(emissions).toHaveLength(2)
    expect(emissions[1][0].loaded).toBe(20)
    tracker.recordProgress({ attachmentId: "missing", loaded: 1, total: 1 })
    expect(emissions).toHaveLength(2)
  })

  it("beginManual 在已有进行中任务时共用记录，不重复广播", async () => {
    const { tracker, emissions } = makeTracker()
    tracker.recordState(startEvent("a1"))
    const before = emissions.length
    const { task, shared } = tracker.beginManual("m-a1", "a1")
    expect(shared).toBe(true)
    expect(task.status).toBe("prefetching")
    expect(emissions.length).toBe(before)
  })

  it("beginManual 没有进行中任务时创建手动任务并沿用旧记录的文件名/总数", () => {
    const { tracker } = makeTracker()
    tracker.recordState(startEvent("a1", "manual"))
    tracker.recordProgress({ attachmentId: "a1", loaded: 5, total: 50 })
    tracker.recordPath("a1", "/tmp/a.pdf")
    const { task, shared } = tracker.beginManual("m-a1", "a1")
    expect(shared).toBe(false)
    expect(task).toMatchObject({
      status: "downloading",
      source: "manual",
      filename: "合同.pdf",
      total: 50,
      loaded: 0,
      path: null
    })
  })

  it("recordPath 把下载中任务标记为 done 并保留为最近完成的手动记录", () => {
    const { tracker } = makeTracker()
    tracker.beginManual("m-a1", "a1")
    tracker.recordPath("a1", "/tmp/saved.pdf")
    const task = tracker.get("a1")
    expect(task).toMatchObject({ status: "done", path: "/tmp/saved.pdf", finishedAt: 1_000 })
    expect(tracker.list().map((item) => item.attachmentId)).toEqual(["a1"])
  })

  it("list 最多保留 20 条已完成的手动记录，进行中的任务始终列出", () => {
    const { tracker } = makeTracker()
    for (let index = 0; index < 25; index += 1) {
      const id = "done-" + index
      tracker.beginManual("m-" + id, id)
      tracker.recordPath(id, "/tmp/" + id)
      vi.advanceTimersByTime(1)
    }
    tracker.recordState(startEvent("prefetch-1"))
    const tasks = tracker.list()
    expect(tasks[0].attachmentId).toBe("prefetch-1")
    expect(tasks.filter((task) => task.status === "done")).toHaveLength(20)
  })

  it("markCanceled 标记取消并立即广播；clearFinishedManual 只清已结束的手动任务", () => {
    const { tracker, emissions } = makeTracker()
    tracker.beginManual("m-1", "a1")
    tracker.markCanceled("a1")
    expect(tracker.get("a1")).toMatchObject({ status: "canceled" })
    tracker.recordState(startEvent("a2", "prefetch"))
    const before = emissions.length
    expect(tracker.clearFinishedManual()).toBe(1)
    expect(emissions.length).toBe(before + 1)
    expect(tracker.get("a1")).toBeUndefined()
    expect(tracker.get("a2")?.status).toBe("prefetching")
  })

  it("finish 写入错误信息并保留手动记录；activeIds / hasActive 只认进行中", () => {
    const { tracker } = makeTracker()
    tracker.beginManual("m-1", "a1")
    expect(tracker.hasActive("a1")).toBe(true)
    expect(tracker.activeIds()).toEqual(["a1"])
    tracker.finish("a1", "error", "网络失败")
    expect(tracker.hasActive("a1")).toBe(false)
    expect(tracker.activeIds()).toEqual([])
    expect(tracker.get("a1")).toMatchObject({ status: "error", error: "网络失败" })
  })

  it("enqueue 把批量等待项标为 queued 并计入 activeIds；dequeue 只清 queued", () => {
    const { tracker, emissions } = makeTracker()
    tracker.beginManual("m-1", "a1")
    const before = emissions.length
    tracker.enqueue([
      { messageId: "m-1", attachmentId: "a1" },
      { messageId: "m-2", attachmentId: "a2" }
    ])
    expect(emissions.length).toBe(before + 1)
    // 已在下载的项不被覆盖
    expect(tracker.get("a1")?.status).toBe("downloading")
    expect(tracker.get("a2")?.status).toBe("queued")
    expect(tracker.activeIds().sort()).toEqual(["a1", "a2"])
    tracker.dequeue("a1")
    expect(tracker.get("a1")?.status).toBe("downloading")
    tracker.dequeue("a2")
    expect(tracker.get("a2")).toBeUndefined()
    expect(tracker.activeIds()).toEqual(["a1"])
  })

  it("queued 被 beginManual 接管后转成 downloading", () => {
    const { tracker } = makeTracker()
    tracker.enqueue([{ messageId: "m-1", attachmentId: "a1" }])
    const { task, shared } = tracker.beginManual("m-1", "a1")
    expect(shared).toBe(false)
    expect(task.status).toBe("downloading")
  })
})
