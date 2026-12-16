import { describe, expect, it } from "vitest"
import { WorkTracker } from "./work-tracker"

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe("WorkTracker", () => {
  it("按组登记在途任务，完成后自动移除", async () => {
    const tracker = new WorkTracker()
    const gate = deferred<void>()
    const tracked = tracker.track("queue", gate.promise)
    expect(tracker.isIdle()).toBe(false)
    expect(tracker.pending("queue")).toHaveLength(1)
    expect(tracker.pending("archive")).toHaveLength(0)
    gate.resolve()
    await tracked
    await Promise.resolve()
    expect(tracker.isIdle()).toBe(true)
    expect(tracker.pending()).toEqual([])
  })

  it("drain 等待指定组全部落定（成功与失败都算落定）", async () => {
    const tracker = new WorkTracker()
    const a = deferred<void>()
    const b = deferred<void>()
    const failed = deferred<void>()
    tracker.track("queue", a.promise)
    tracker.track("archive", b.promise)
    tracker.track("queue", failed.promise)
    let done = false
    const draining = tracker.drain(["queue", "archive"], 1_000).then((ok) => {
      done = true
      return ok
    })
    a.resolve()
    failed.reject(new Error("boom"))
    await Promise.resolve()
    expect(done).toBe(false)
    b.resolve()
    expect(await draining).toBe(true)
  })

  it("只等指定组，不等待其它组", async () => {
    const tracker = new WorkTracker()
    const other = deferred<void>()
    tracker.track("attachments", other.promise)
    expect(await tracker.drain(["queue"], 50)).toBe(true)
    expect(tracker.pending("attachments")).toHaveLength(1)
    other.resolve()
    await other
  })

  it("超时返回 false，迟到的任务仍能完成", async () => {
    const tracker = new WorkTracker()
    const gate = deferred<void>()
    tracker.track("backfill", gate.promise)
    expect(await tracker.drain(["backfill"], 20)).toBe(false)
    gate.resolve()
    await gate
    await Promise.resolve()
    expect(tracker.isIdle("backfill")).toBe(true)
  })

  it("drain(null) 等待所有组；空 tracker 立即返回 true", async () => {
    const tracker = new WorkTracker()
    expect(await tracker.drain(null, 20)).toBe(true)
    const a = deferred<void>()
    const b = deferred<void>()
    tracker.track("queue", a.promise)
    tracker.track("empty", b.promise)
    const draining = tracker.drain(null, 1_000)
    a.resolve()
    b.resolve()
    expect(await draining).toBe(true)
  })
})
