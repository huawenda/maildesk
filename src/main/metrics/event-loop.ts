import { monitorEventLoopDelay } from "node:perf_hooks"
import type { EventLoopStats } from "@shared/types"

/**
 * 主进程事件循环延迟采样（P4 进程拆分的触发指标）。
 *
 * 用 `monitorEventLoopDelay` 的直方图统计最近一个窗口的 p50 / p95 / p99 / max：
 * - 分辨率 10ms，采样开销可以忽略；
 * - 每 5 分钟重置一次直方图，面板看到的是「最近 5 分钟」，而不是开机以来的累计值；
 * - 只读，不写库、不落盘；同步状态页的底栏与复制诊断会读取。
 *
 * 参考阈值（设计文档 P4）：同步期间 p95 > 50ms 才考虑把同步拆到 utilityProcess。
 */

const WINDOW_MS = 5 * 60_000

let histogram: ReturnType<typeof monitorEventLoopDelay> | null = null
let windowStartedAt = 0

export function startEventLoopMetrics(): void {
  if (histogram) return
  histogram = monitorEventLoopDelay({ resolution: 10 })
  histogram.enable()
  windowStartedAt = Date.now()
  const timer = setInterval(() => {
    histogram?.reset()
    windowStartedAt = Date.now()
  }, WINDOW_MS)
  // 不阻止进程退出
  timer.unref()
}

export function eventLoopStats(): EventLoopStats {
  if (!histogram) {
    return { windowMs: 0, p50: 0, p95: 0, p99: 0, max: 0, samples: 0 }
  }
  const ms = (value: number): number => Math.round((value / 1e6) * 10) / 10
  return {
    windowMs: Date.now() - windowStartedAt,
    p50: ms(histogram.percentile(50)),
    p95: ms(histogram.percentile(95)),
    p99: ms(histogram.percentile(99)),
    max: ms(histogram.max),
    samples: histogram.count
  }
}
