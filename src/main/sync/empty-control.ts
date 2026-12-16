/**
 * 清空文件夹控制器：同一文件夹复用同一个任务、不同文件夹排队、安全点停止。
 */
import type { ImapFlow } from "imapflow"
import type { Account, FolderEmptyProgress } from "@shared/types"
import { runEmptyPass } from "./empty-pass"

export interface EmptyControlOptions {
  account: Account
  stopped(): boolean
  schedule<T>(task: () => Promise<T>): Promise<T>
  track<T>(promise: Promise<T>): Promise<T>
  client(): ImapFlow | null
  ensureConnected(): Promise<void>
  withoutServerEvents<T>(fn: () => Promise<T>): Promise<T>
  forgetPendingFlags(folderId: string, uids?: number[]): void
  emitEmptyProgress(progress: FolderEmptyProgress): void
  emitMessages(folderId: string): void
  markFolderSynced(folderId: string): void
}

export class EmptyController {
  private task: { folderId: string; promise: Promise<{ deleted: number; failed: number; stopped?: boolean }> } | null =
    null
  private halt = false

  constructor(private readonly opts: EmptyControlOptions) {}

  get running(): boolean {
    return this.task !== null
  }

  /** 清空文件夹：按批推进并上报进度；同一文件夹重复点击复用同一个 Promise。 */
  run(folderId: string): Promise<{ deleted: number; failed: number; stopped?: boolean }> {
    if (this.task?.folderId === folderId) return this.task.promise
    this.halt = false
    const promise = this.opts.track(this.opts.schedule(() => this.pass(folderId)))
    const task = { folderId, promise }
    this.task = task
    void promise.finally(() => {
      if (this.task === task) this.task = null
    })
    return promise
  }

  /** 安全点停止：当前一批结束就收尾；已删的保留。 */
  stop(folderId?: string): boolean {
    if (!this.task || (folderId && this.task.folderId !== folderId)) return false
    this.halt = true
    return true
  }

  private pass(folderId: string): Promise<{ deleted: number; failed: number; stopped?: boolean }> {
    return runEmptyPass(
      {
        account: this.opts.account,
        client: () => this.opts.client(),
        ensureConnected: () => this.opts.ensureConnected(),
        stopped: () => this.opts.stopped(),
        shouldStop: () => this.halt,
        withoutServerEvents: (fn) => this.opts.withoutServerEvents(fn),
        forgetPendingFlags: (targetFolderId, uids) => this.opts.forgetPendingFlags(targetFolderId, uids),
        emitEmptyProgress: (progress) => this.opts.emitEmptyProgress(progress),
        emitMessages: (targetFolderId) => this.opts.emitMessages(targetFolderId),
        onFolderSynced: (targetFolderId) => this.opts.markFolderSynced(targetFolderId)
      },
      folderId
    )
  }
}
