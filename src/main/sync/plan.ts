/**
 * 同步决策（P2 状态机）。
 *
 * 纯函数：只根据「本地持久化事实 + 本次 SELECT 观察到的服务端状态 + 能力」决定这一趟要做什么，
 * 不碰网络、SQLite、定时器。执行器（engine）负责把 decision 变成命令。
 */
import type { SyncMode } from "@shared/types"

export type PassMode =
  | "reset"
  | "bootstrap"
  | "delta-qresync"
  | "delta-condstore"
  | "delta-full"
  | "noop"

export interface PassFacts {
  /** 上次看到的 UIDVALIDITY；新文件夹为 null */
  uidValidity: number | null
  /** 已提交的最高 UID；0 表示还没建立过窗口 */
  lastSyncedUid: number
  /** 上次成功同步的 HIGHESTMODSEQ（十进制字符串） */
  highestModseq: string | null
  syncEpoch: number
}

export interface PassServer {
  uidValidity: number
  uidNext: number
  /** 本次 SELECT 返回的 HIGHESTMODSEQ；服务器不支持时为 null */
  highestModseq: string | null
  /** SELECT 返回的邮件总数 */
  exists: number
  /** 服务器声明邮箱不支持 modseq（NOMODSEQ） */
  noModseq: boolean
}

export interface PassCaps {
  qresync: boolean
  condstore: boolean
}

export interface PassInput {
  facts: PassFacts
  server: PassServer
  caps: PassCaps
  /** 首次同步 / 首屏窗口封数 */
  limit: number
}

export type PassDecision =
  | { mode: "reset"; reason: "uidvalidity" }
  | { mode: "bootstrap"; from: number; to: number; expected: number }
  | {
      mode: "delta-qresync" | "delta-condstore"
      from: number
      to: number
      expected: number
      changedSince: string
    }
  | { mode: "delta-full"; from: number; to: number; expected: number }
  | { mode: "noop" }

const expectedCount = (from: number, to: number, exists: number): number => {
  if (to < from) return 0
  return Math.min(to - from + 1, Math.max(exists, 1))
}

/**
 * 决策顺序：
 * 1. UIDVALIDITY 变了 → reset（整箱重建，由执行器处理）
 * 2. 还没建立过窗口 → bootstrap（首屏窗口）
 * 3. 没有新 UID、modseq 也没变 → noop
 * 4. QRESYNC → CONDSTORE → 全量（只拉新头，删除/标志交给对账）
 *
 * 注意：QRESYNC 的 changed/vanished 由 SELECT 期间的 imapflow 事件送达，
 * 这里只决定「是否值得走带 changedSince 的 SELECT」以及新头的范围。
 */
export function planPass(input: PassInput): PassDecision {  const { facts, server, caps, limit } = input

  if (facts.uidValidity !== null && facts.uidValidity !== server.uidValidity) {
    return { mode: "reset", reason: "uidvalidity" }
  }

  const highest = Math.max(server.uidNext - 1, 0)

  if (facts.lastSyncedUid <= 0) {
    const from = Math.max(1, highest - limit + 1)
    return { mode: "bootstrap", from, to: highest, expected: expectedCount(from, highest, server.exists) }
  }

  const from = facts.lastSyncedUid + 1
  const hasNew = from <= highest
  const baseline = facts.highestModseq
  const serverModseq = server.highestModseq
  // modseq 是 63 位无符号数，按十进制字符串比较；两边都有才谈得上「有没有变」
  const modseqChanged = Boolean(baseline && serverModseq && baseline !== serverModseq)
  if (!hasNew && !modseqChanged) return { mode: "noop" }

  const expected = expectedCount(from, highest, server.exists)
  const canCompareModseq = !server.noModseq && Boolean(baseline) && Boolean(serverModseq)

  if (canCompareModseq && caps.qresync) {
    return { mode: "delta-qresync", from, to: highest, expected, changedSince: baseline as string }
  }
  if (canCompareModseq && caps.condstore) {
    return { mode: "delta-condstore", from, to: highest, expected, changedSince: baseline as string }
  }
  return { mode: "delta-full", from, to: highest, expected }
}

/**
 * 写进 `sync_pass.mode` / `folder.last_scan_kind` 的模式。
 *
 * 执行器在规划前就把 UIDVALIDITY 不一致的文件夹重置成「没有基线」，
 * 所以 `planPass` 这时只会给出 bootstrap，`reset` 分支在引擎里永远走不到；
 * 必须由调用方把「本轮确实重建过」传进来，面板才能看到 UID 重建。
 */
export function toStoredMode(decision: PassDecision, uidValidityReset = false): SyncMode {
  if (uidValidityReset) return "reset"
  switch (decision.mode) {
    case "delta-qresync":
      return "qresync"
    case "delta-condstore":
      return "condstore"
    case "noop":
      return "noop"
    case "reset":
      return "reset"
    default:
      return "full"
  }
}
