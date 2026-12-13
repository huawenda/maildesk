import { describe, expect, it } from "vitest"
import { planPass, type PassCaps, type PassFacts, type PassInput, type PassServer } from "./plan"

interface Patch {
  facts?: Partial<PassFacts>
  server?: Partial<PassServer>
  caps?: Partial<PassCaps>
  limit?: number
}

const base = (patch: Patch = {}): PassInput => ({
  facts: {
    uidValidity: 10,
    lastSyncedUid: 100,
    highestModseq: "5000",
    syncEpoch: 0,
    ...patch.facts
  },
  server: {
    uidValidity: 10,
    uidNext: 101,
    highestModseq: "5000",
    exists: 100,
    noModseq: false,
    ...patch.server
  },
  caps: { qresync: true, condstore: true, ...patch.caps },
  limit: patch.limit ?? 200
})

describe("planPass", () => {
  it("UIDVALIDITY 变了：整箱重建", () => {
    expect(planPass(base({ server: { uidValidity: 11 } }))).toEqual({
      mode: "reset",
      reason: "uidvalidity"
    })
  })

  it("新文件夹：首屏窗口", () => {
    const decision = planPass(
      base({
        facts: { uidValidity: null, lastSyncedUid: 0, highestModseq: null, syncEpoch: 0 },
        server: { uidValidity: 10, uidNext: 501, highestModseq: "9000", exists: 500 },
        limit: 200
      })
    )
    expect(decision).toEqual({ mode: "bootstrap", from: 301, to: 500, expected: 200 })
  })

  it("空箱：bootstrap 不取任何 UID", () => {
    const decision = planPass(
      base({
        facts: { uidValidity: null, lastSyncedUid: 0, highestModseq: null, syncEpoch: 0 },
        server: { uidValidity: 10, uidNext: 1, highestModseq: null, exists: 0 }
      })
    )
    expect(decision).toEqual({ mode: "bootstrap", from: 1, to: 0, expected: 0 })
  })

  it("有新邮件 + QRESYNC：走带 changedSince 的增量", () => {
    const decision = planPass(base({ server: { uidNext: 106, exists: 105 } }))
    expect(decision).toEqual({
      mode: "delta-qresync",
      from: 101,
      to: 105,
      expected: 5,
      changedSince: "5000"
    })
  })

  it("有新邮件、只有 CONDSTORE：降级到 CHANGEDSINCE", () => {
    const decision = planPass(base({ caps: { qresync: false, condstore: true }, server: { uidNext: 104 } }))
    expect(decision.mode).toBe("delta-condstore")
    if (decision.mode === "delta-condstore") {
      expect(decision.changedSince).toBe("5000")
      expect(decision.from).toBe(101)
    }
  })

  it("什么能力都没有：只拉新头，删除/标志交给对账", () => {
    const decision = planPass(
      base({ caps: { qresync: false, condstore: false }, server: { uidNext: 103 } })
    )
    expect(decision).toEqual({ mode: "delta-full", from: 101, to: 102, expected: 2 })
  })

  it("没有新邮件、modseq 没变：noop", () => {
    expect(planPass(base())).toEqual({ mode: "noop" })
  })

  it("没有新邮件、只有标志/删除变化：仍走 QRESYNC", () => {
    const decision = planPass(base({ server: { highestModseq: "5001" } }))
    expect(decision).toEqual({
      mode: "delta-qresync",
      from: 101,
      to: 100,
      expected: 0,
      changedSince: "5000"
    })
  })

  it("没有 modseq 基线（升级后首轮）：不会假装能增量", () => {
    const decision = planPass(
      base({ facts: { highestModseq: null }, server: { uidNext: 102 } })
    )
    expect(decision.mode).toBe("delta-full")
  })

  it("服务器声明 NOMODSEQ：QRESYNC/CONDSTORE 都不走", () => {
    const decision = planPass(base({ server: { uidNext: 102, noModseq: true } }))
    expect(decision.mode).toBe("delta-full")
  })

  it("modseq 按字符串精确比较，不受 Number 精度影响", () => {
    const decision = planPass(
      base({
        facts: { highestModseq: "9007199254740993" },
        server: { highestModseq: "9007199254740994" }
      })
    )
    expect(decision.mode).toBe("delta-qresync")
    if (decision.mode === "delta-qresync") {
      expect(decision.changedSince).toBe("9007199254740993")
    }
  })
})
