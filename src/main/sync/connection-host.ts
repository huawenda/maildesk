/**
 * 主连接与正文 worker 连接宿主：连接建立、健康检查、worker 连接保活与断开回收。
 * 状态机、事件处理与重连调度通过回调交回 SyncEngine。
 */
import { ImapFlow } from "imapflow"
import type { ExpungeEvent, FlagsEvent } from "imapflow"
import { ipcError } from "@shared/errors"
import type { Account, SyncState } from "@shared/types"
import { logger } from "../log"
import { openPassword } from "../security/credentials"
import { buildImapOptions } from "./connection"

/** 正文 worker 的 socket 超时：比主连接的 120s 短一截。 */
const BODY_SOCKET_TIMEOUT = 90_000
/** worker 空闲保活间隔：比网关的回收窗口短一截，别让它有机会静默断掉 */
const BODY_KEEPALIVE_MS = 60_000
/** 主连接健康检查：半开 socket 不会触发 close 事件，靠定时检查 usable 发现并重连。 */
const HEALTH_INTERVAL = 30_000

export interface ConnectionHostOptions {
  account: Account
  stopped(): boolean
  onState(state: SyncState): void
  onFail(message: string): void
  onScheduleReconnect(): void
  onConnected(): void
  onExists(path: string): void
  onExpunge(event: ExpungeEvent): void
  onFlags(event: FlagsEvent): void
}

export class ConnectionHost {
  current: ImapFlow | null = null
  /** 正文下载的额外连接（下标 0 起，主连接不算）；服务端拒绝会话时留空。 */
  private bodyClients: (ImapFlow | undefined)[] = []
  /** 正文连接的 NOOP 保活定时器（按下标一一对应 bodyClients） */
  private bodyKeepAlives = new Map<number, NodeJS.Timeout>()
  /** 并发调用 ensureConnected 时共用同一次 connect，避免同时开出多条主连接 */
  private connectPromise: Promise<void> | null = null
  private healthTimer: NodeJS.Timeout | null = null

  constructor(private readonly opts: ConnectionHostOptions) {}

  get client(): ImapFlow | null {
    return this.current
  }

  set client(value: ImapFlow | null) {
    this.current = value
  }

  get usable(): boolean {
    return Boolean(this.current && this.current.usable)
  }

  async ensureConnected(): Promise<void> {
    if (this.current?.usable) return
    // 附件下载、重连定时器、同步队列可能同时发现断线：只允许一条 connect 在飞
    if (this.connectPromise) return this.connectPromise
    const promise = this.connect().finally(() => {
      if (this.connectPromise === promise) this.connectPromise = null
    })
    this.connectPromise = promise
    return promise
  }

  private async connect(): Promise<void> {
    if (this.current?.usable) return
    if (this.current) {
      // 半开 socket：直接丢掉，不要拿它继续执行命令
      const dead = this.current
      this.current = null
      void dead.logout().catch(() => undefined)
    }
    if (this.opts.stopped()) return
    this.opts.onState("connecting")
    const password = await openPassword(this.opts.account.id)
    if (!password) {
      this.opts.onFail("账户缺少授权码，请重新在账户设置里填写")
      throw ipcError("auth", "missing password")
    }
    const client = new ImapFlow(
      buildImapOptions(
        {
          host: this.opts.account.imapHost,
          port: this.opts.account.imapPort,
          security: this.opts.account.security,
          username: this.opts.account.username
        },
        password,
        // imapflow 默认空闲 15s 才进 IDLE，缩短到 5s 让推送型服务商更及时
        { autoIdleDelay: 5_000 }
      )
    )

    client.on("error", (error) => {
      if (this.opts.stopped()) return
      logger.error("[sync] imap error", this.opts.account.email, String(error))
      if (this.current === client) this.current = null
      this.opts.onFail(String(error))
      this.opts.onScheduleReconnect()
    })
    client.on("close", () => {
      if (this.current === client) this.current = null
      if (this.opts.stopped()) return
      this.opts.onState("disconnected")
      this.opts.onScheduleReconnect()
    })
    client.on("exists", (data) => {
      this.opts.onExists(data.path)
    })
    // QRESYNC 开启后，服务端把 VANISHED / 变化标志以事件送达；IDLE 期间的删除与已读
    // 也能立刻落到本地，不必等 3 分钟对账。没有 QRESYNC 时 expunge 只有 seq，留给对账。
    // 旧连接被替换后仍可能吐事件，必须确认事件来自当前 client。
    client.on("expunge", (event) => {
      if (this.current === client) this.opts.onExpunge(event)
    })
    client.on("flags", (event) => {
      if (this.current === client) this.opts.onFlags(event)
    })

    await client.connect()
    this.current = client
    this.opts.onConnected()
  }

  /**
   * 正文下载专用连接（不参与 IDLE、不接管任何同步状态）。服务端限制并发会话时
   * connect 会失败，这里只记一次日志并退回主连接，不影响同步本身。
   */
  async ensureWorkerClient(index: number): Promise<ImapFlow | null> {
    if (this.opts.stopped()) return null
    const existing = this.bodyClients[index]
    if (existing?.usable) return existing
    if (existing) {
      this.bodyClients[index] = undefined
      this.stopWorkerKeepAlive(index)
      void existing.logout().catch(() => undefined)
    }
    const password = await openPassword(this.opts.account.id)
    if (!password) return null
    const client = new ImapFlow(
      buildImapOptions(
        {
          host: this.opts.account.imapHost,
          port: this.opts.account.imapPort,
          security: this.opts.account.security,
          username: this.opts.account.username
        },
        password,
        // 正文连接不等 IDLE：空闲时靠下面的 NOOP 保活，超时改短（网关 2~3 分钟就回收）
        { disableAutoIdle: true, socketTimeout: BODY_SOCKET_TIMEOUT }
      )
    )
    client.on("error", (error) => {
      logger.error("[sync] body worker error", this.opts.account.email, String(error))
      this.bodyClients[index] = undefined
      this.stopWorkerKeepAlive(index)
    })
    client.on("close", () => {
      this.bodyClients[index] = undefined
      this.stopWorkerKeepAlive(index)
    })
    try {
      await client.connect()
    } catch (error) {
      logger.error("[sync] body worker connect failed", this.opts.account.email, String(error))
      return null
    }
    this.bodyClients[index] = client
    // 空闲保活：发一条 NOOP，避免服务端静默回收后「下一个请求干等 40s 才超时」
    const timer = setInterval(() => {
      if (!client.usable) return
      void client.noop().catch(() => undefined)
    }, BODY_KEEPALIVE_MS)
    timer.unref?.()
    this.bodyKeepAlives.set(index, timer)
    if (process.env.MAILDESK_SYNC_DEBUG) logger.info("[sync] body worker connected", this.opts.account.email, index + 2)
    return client
  }

  /** 收掉某条正文连接的保活定时器；不传 index 表示全部。 */
  stopWorkerKeepAlive(index?: number): void {
    if (index === undefined) {
      for (const timer of this.bodyKeepAlives.values()) clearInterval(timer)
      this.bodyKeepAlives.clear()
      return
    }
    const timer = this.bodyKeepAlives.get(index)
    if (timer) clearInterval(timer)
    this.bodyKeepAlives.delete(index)
  }

  /** 丢掉已不可用的主连接；连接还活着时什么都不做（重连调度由调用方决定）。 */
  dropDeadConnection(): boolean {
    const client = this.current
    if (!client || client.usable) return false
    this.current = null
    logger.warn("[sync] connection lost, reconnecting", this.opts.account.email)
    void client.logout().catch(() => undefined)
    return true
  }

  /** 30s 看一次主连接：企业网关静默掐断时不会给 close 事件，必须主动发现。 */
  startHealthWatch(): void {
    if (this.healthTimer) return
    this.healthTimer = setInterval(() => {
      if (this.opts.stopped()) return
      if (this.dropDeadConnection()) this.opts.onScheduleReconnect()
    }, HEALTH_INTERVAL)
    this.healthTimer.unref?.()
  }

  /** 引擎 stop()：停保活、登出主连接与全部 worker 连接。 */
  stopConnections(): void {
    if (this.healthTimer) clearInterval(this.healthTimer)
    this.healthTimer = null
    const client = this.current
    this.current = null
    if (client) void client.logout().catch(() => undefined)
    // 正文下载的额外会话也要收掉，否则进程退出前服务端会多挂几条会话
    this.stopWorkerKeepAlive()
    for (const worker of this.bodyClients) {
      if (worker) void worker.logout().catch(() => undefined)
    }
    this.bodyClients = []
  }
}
