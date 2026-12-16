/**
 * 引擎在途工作追踪器：把排队任务、归档、清空、回溯等异步工作登记到同一个地方，
 * 停机 / 删账户时按组等待它们收尾（带超时），避免删库后还有写入动作在途。
 */
export class WorkTracker {
  private readonly groups = new Map<string, Set<Promise<unknown>>>()

  /** 登记一个 Promise（不吞异常，返回原 Promise 给调用方继续处理）。结束时自动移除。 */
  track<T>(group: string, promise: Promise<T>): Promise<T> {
    let set = this.groups.get(group)
    if (!set) {
      set = new Set()
      this.groups.set(group, set)
    }
    set.add(promise)
    const cleanup = () => {
      const current = this.groups.get(group)
      if (!current) return
      current.delete(promise)
      if (current.size === 0) this.groups.delete(group)
    }
    promise.then(cleanup, cleanup)
    return promise
  }

  /** 某组（或全部）当前在途的 Promise 快照。 */
  pending(group?: string): Promise<unknown>[] {
    if (group) return [...(this.groups.get(group) ?? [])]
    return [...this.groups.values()].flatMap((set) => [...set])
  }

  isIdle(group?: string): boolean {
    return this.pending(group).length === 0
  }

  /**
   * 等待指定组收尾；返回是否在超时前全部完成。
   * 只等待调用时的快照：引擎已 stop 时不应再产生新任务，随后再检查一轮即可。
   */
  async drain(groups: string[] | null, timeoutMs: number): Promise<boolean> {
    const waits = groups ? groups.flatMap((group) => this.pending(group)) : this.pending()
    if (waits.length === 0) return true
    const all = Promise.allSettled(waits).then(() => undefined)
    let timer: ReturnType<typeof setTimeout> | null = null
    const timeout = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), timeoutMs)
      timer.unref?.()
    })
    try {
      const result = await Promise.race([all.then(() => "done" as const), timeout])
      return result === "done"
    } finally {
      if (timer) clearTimeout(timer)
    }
  }
}
