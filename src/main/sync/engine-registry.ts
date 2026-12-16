/**
 * 同步引擎的注册表与生命周期：每个账户一个 `SyncEngine`，这里负责创建、启停、重连、
 * 首次同步暂停/恢复与整体状态汇总。窗口广播通过 `broadcast.ts` 注入，模块本身不碰 Electron 窗口 API。
 */
import { logger } from "../log"
import { eventLoopStats } from "../metrics/event-loop"
import type { Folder, SyncOverview, SyncState, SyncStatus } from "@shared/types"
import { listAccounts } from "../db/accounts"
import { listFolders } from "../db/folders"
import { pruneCarry } from "../db/carry"
import { updateFirstSync } from "../db/first-sync"
import { SyncEngine } from "./engine"
import { emitSync } from "./events"
import {
  broadcast,
  broadcastAttachmentProgress,
  broadcastAttachmentState
} from "./broadcast"

const engines = new Map<string, SyncEngine>()

export function engineFor(accountId: string): SyncEngine | null {
  const cached = engines.get(accountId)
  if (cached) return cached
  const account = listAccounts().find((item) => item.id === accountId)
  if (!account) return null
  const engine = new SyncEngine(account, {
    emit: emitSync,
    emitAttachmentState: broadcastAttachmentState,
    emitAttachmentProgress: broadcastAttachmentProgress,
    emitArchiveProgress: (progress) => broadcast("archiveProgress", progress),
    emitEmptyProgress: (progress) => broadcast("foldersEmptyProgress", progress)
  })
  engines.set(accountId, engine)
  return engine
}

export function getEngine(accountId: string): SyncEngine | undefined {
  return engines.get(accountId)
}

/** 启动时把所有已配置账户拉起来（缺授权码的会停在 error，不影响别的账户）。 */
export function startSync(): void {
  // UIDVALIDITY 重建的 carry 是临时数据：长期没回溯到底的文件夹靠 30 天兜底清理
  try {
    pruneCarry()
  } catch (error) {
    logger.warn("[sync] prune carry failed", String(error))
  }
  for (const account of listAccounts()) void engineFor(account.id)?.start().catch(() => undefined)
}

export function startAccountSync(accountId: string): void {
  void engineFor(accountId)?.start().catch(() => undefined)
}

export function stopAccountSync(accountId: string): void {
  const engine = engines.get(accountId)
  if (!engine) return
  engine.stop()
  engines.delete(accountId)
}

/** 删除账户前用：先移出引擎表，再等队列/回溯收尾，避免删库后还在写。 */
export async function stopAccountSyncAndWait(accountId: string): Promise<void> {
  const engine = engines.get(accountId)
  if (!engine) return
  engines.delete(accountId)
  await engine.stopAndDrain()
}

/** 「同步状态」面板：重连某个账户（error / disconnected 时用）。 */
export function reconnectAccount(accountId: string): boolean {
  stopAccountSync(accountId)
  startAccountSync(accountId)
  return true
}

/**
 * 暂停首次同步：停引擎、保留 first_sync 阶段与游标；引擎留在 engines 里是为了
 * 同步状态页仍能看到这个账户（状态 disconnected + 首次同步已暂停）。
 */
export async function pauseFirstSync(accountId: string): Promise<void> {
  const engine = engines.get(accountId) ?? engineFor(accountId)
  if (!engine) return
  await engine.pauseFirstSync()
}

/** 恢复首次同步：清 paused 后换一个新引擎，从暂停时的阶段续跑。 */
export function resumeFirstSync(accountId: string): void {
  updateFirstSync(accountId, { paused: false })
  const engine = engines.get(accountId)
  if (engine) {
    engine.stop()
    engines.delete(accountId)
  }
  startAccountSync(accountId)
}

/** 「同步状态」面板：全量只读快照。只读内存与本地库，不发起 IMAP 请求。 */
export function syncOverview(): SyncOverview {
  return {
    generatedAt: Date.now(),
    accounts: [...engines.values()].map((engine) => engine.snapshot()),
    eventLoop: eventLoopStats()
  }
}

export function stopSync(): void {
  for (const engine of engines.values()) engine.stop()
  engines.clear()
}

/** 退出用：停止所有引擎并等待队列 / 回溯 / 归档 / 清空 / 附件下载收尾（每账户带超时）。 */
export async function stopSyncAndDrain(timeoutMs = 5_000): Promise<void> {
  const running = [...engines.values()]
  engines.clear()
  await Promise.allSettled(running.map((engine) => engine.stopAndDrain(timeoutMs)))
}

/** 「选择文件夹」：连服务器刷新清单并返回全部文件夹（含未勾选的）。 */
export async function scanFolders(accountId: string): Promise<Folder[]> {
  const engine = engineFor(accountId)
  if (!engine) return listFolders(accountId)
  return engine.scanFolders()
}

export async function syncNow(accountId?: string): Promise<void> {
  const targets = accountId ? [accountId] : listAccounts().map((account) => account.id)
  for (const id of targets) {
    const engine = engineFor(id)
    if (!engine) continue
    if (engine.status().state === "disconnected") await engine.start()
    else await engine.syncNow()
  }
}

/** 「新邮件自动下载附件」开关或大小上限改了：清掉超限跳过标记并立即重试待预取队列（S4）。 */
export function notifyPrefetchSettingsChanged(): void {
  for (const engine of engines.values()) engine.prefetchSettingsChanged()
}

/** 手动批量下载 / 保存进行中：暂停所有账户启动新的自动预取。 */
export function pauseAutoPrefetchForBatch(): void {
  for (const engine of engines.values()) engine.pauseAutoPrefetch()
}

/** 批量任务结束（完成 / 取消 / 失败）后恢复自动预取队列。 */
export function resumeAutoPrefetchAfterBatch(): void {
  for (const engine of engines.values()) engine.resumeAutoPrefetch()
}

/** 删除本地副本后：让该附件不再被自动预取重新下载（持久化队列里打跳过标记）。 */
export function suppressPrefetchForAttachment(messageId: string, attachmentId: string): void {
  for (const engine of engines.values()) engine.suppressPrefetchAttachment(messageId, attachmentId)
}

const PRECEDENCE: SyncState[] = ["error", "fetching", "selecting", "connecting", "idling", "disconnected"]

/** 在所有引擎里取消同一个附件的下载（任务可能属于任一账户），返回是否有人接住。 */
export function cancelDownloadOnEngines(attachmentId: string): boolean {
  for (const engine of engines.values()) {
    if (engine.cancelDownload(attachmentId)) return true
  }
  return false
}

export function syncStatus(accountId?: string): SyncStatus {
  // 界面按账户投影：指定账户时只回这一家的状态，避免多账户时进度串台
  if (accountId) {
    const engine = engines.get(accountId)
    return engine ? engine.status() : { state: "disconnected", accountId }
  }
  const all = [...engines.values()].map((engine) => engine.status())
  if (all.length === 0) return { state: "disconnected" }
  for (const state of PRECEDENCE) {
    const hit = all.find((item) => item.state === state)
    if (hit) return hit
  }
  return all[0]
}
