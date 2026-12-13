import { describe, expect, it } from "vitest"
import imapkit from "imapkit"
import { ImapFlow } from "imapflow"
import type { ExpungeEvent, FlagsEvent } from "imapflow"

/**
 * IMAP 协议契约回放（imapkit，进程内假服务器）。
 *
 * 这里不测引擎（引擎依赖 Electron），只锁住引擎依赖的 imapflow / 服务器行为：
 * - QRESYNC 基线 SELECT 真的会给出 VANISHED (EARLIER) 与 flags 事件；
 * - UIDVALIDITY 重置会让已选会话收到 BYE、新会话看到新的 UID 体系；
 * - 无 UIDPLUS 时 MOVE 没有 uidMap（引擎据此走 pending_move）；
 * - 连接被服务器断开后 usable=false，重连能继续。
 *
 * 真实 provider 的怪癖（QQ 幽灵 UID、iCloud 假 QRESYNC）仍按 docs/testing.md 手测。
 */

const PLUGINS_QRESYNC = ["ENABLE", "CONDSTORE", "QRESYNC", "IDLE", "MOVE", "UIDPLUS"]

const raw = (id: string, subject = "hello"): string =>
  `From: A <a@example.com>\r\nTo: B <b@example.com>\r\nSubject: ${subject}\r\n` +
  `Message-ID: <${id}@example.com>\r\nDate: Mon, 01 Dec 2025 10:00:00 +0000\r\n\r\nBody ${id}\r\n`

interface ServerContext {
  server: ReturnType<typeof imapkit>
  port: number
}

async function withServer(plugins: string[], fn: (ctx: ServerContext) => Promise<void>): Promise<void> {
  const server = imapkit({
    plugins,
    storage: {
      INBOX: {
        messages: [
          { raw: raw("seed-1"), flags: [] },
          { raw: raw("seed-2"), flags: [] }
        ]
      },
      "": { folders: { Archive: {} } }
    }
  })
  const port = await server.start()
  try {
    await fn({ server, port })
  } finally {
    await server.stop()
  }
}

async function connect(port: number): Promise<ImapFlow> {
  const client = new ImapFlow({
    host: "127.0.0.1",
    port,
    secure: false,
    auth: { user: "testuser", pass: "testpass" },
    logger: false,
    qresync: true
  })
  // 断开注入会产生 socket error；测试里只关心 usable/close，不让它冒成未捕获异常
  client.on("error", () => undefined)
  await client.connect()
  return client
}

/** mailboxOpen 之后 mailbox 才有值，但类型仍是 `false | MailboxObject`。 */
function mailboxOf(client: ImapFlow) {
  const mailbox = client.mailbox
  if (!mailbox) throw new Error("mailbox not open")
  return mailbox
}

describe("IMAP 协议契约（imapkit）", () => {
  it(
    "QRESYNC 基线 SELECT：新标志走 flags、已删除走 VANISHED (EARLIER)",
    async () => {
      await withServer(PLUGINS_QRESYNC, async ({ server, port }) => {
        const client = await connect(port)
        try {
          await client.mailboxOpen("INBOX")
          const baseline = mailboxOf(client).highestModseq
          const uidValidity = mailboxOf(client).uidValidity
          expect(baseline).toBeDefined()
          expect(client.capabilities.has("QRESYNC")).toBe(true)
          await client.mailboxClose()

          // 离线期间：来了一封并标已读，另一封被删除
          const later = server.control.addMessage("INBOX", { raw: raw("later") })
          const removed = server.control.addMessage("INBOX", { raw: raw("removed") })
          server.control.setFlags("INBOX", [later.uid], ["\\Seen"], "add")
          server.control.expungeMessages("INBOX", [removed.uid])

          const flags: FlagsEvent[] = []
          const expunges: ExpungeEvent[] = []
          client.on("flags", (event) => flags.push(event))
          client.on("expunge", (event) => expunges.push(event))

          const lock = await client.getMailboxLock("INBOX", { changedSince: baseline, uidValidity })
          try {
            expect(mailboxOf(client).highestModseq).toBeDefined()
            expect(mailboxOf(client).highestModseq! > baseline!).toBe(true)
            expect(flags.some((event) => event.uid === later.uid && event.flags.has("\\Seen"))).toBe(true)
            expect(
              expunges.some((event) => event.uid === removed.uid && event.vanished && event.earlier)
            ).toBe(true)
          } finally {
            lock.release()
          }
        } finally {
          await client.logout().catch(() => undefined)
        }
      })
    },
    20_000
  )

  it(
    "UIDVALIDITY 重置：已选会话收到 BYE，新会话看到新的 UID 体系且邮件保留",
    async () => {
      await withServer(PLUGINS_QRESYNC, async ({ server, port }) => {
        const client = await connect(port)
        await client.mailboxOpen("INBOX")
        const before = Number(mailboxOf(client).uidValidity)
        const closed = new Promise<void>((resolve) => client.once("close", () => resolve()))

        const result = server.control.resetUidValidity("INBOX", { uids: "renumber" })
        expect(result.uidvalidity).not.toBe(before)

        await closed
        expect(client.usable).toBe(false)

        const next = await connect(port)
        try {
          await next.mailboxOpen("INBOX")
          expect(Number(mailboxOf(next).uidValidity)).toBe(result.uidvalidity)
          expect(mailboxOf(next).exists).toBe(2)
        } finally {
          await next.logout().catch(() => undefined)
        }
      })
    },
    20_000
  )

  it(
    "MOVE：没有 UIDPLUS 时 uidMap 缺失（引擎走 pending_move），有 UIDPLUS 时能回填",
    async () => {
      // 无 UIDPLUS：QQ 等服务器的路径
      await withServer(["ENABLE", "MOVE"], async ({ port }) => {
        const client = await connect(port)
        try {
          await client.mailboxOpen("INBOX")
          expect(client.capabilities.has("UIDPLUS")).toBe(false)
          const uids = await client.search({ all: true }, { uid: true })
          expect(uids).not.toBe(false)
          const result = await client.messageMove(String((uids as number[])[0]), "Archive", { uid: true })
          expect(result).not.toBe(false)
          if (result) expect(result.uidMap).toBeUndefined()
        } finally {
          await client.logout().catch(() => undefined)
        }
      })

      // 有 UIDPLUS：COPYUID 返回，引擎可以原地改行
      await withServer(["ENABLE", "MOVE", "UIDPLUS"], async ({ port }) => {
        const client = await connect(port)
        try {
          await client.mailboxOpen("INBOX")
          expect(client.capabilities.has("UIDPLUS")).toBe(true)
          const uids = await client.search({ all: true }, { uid: true })
          const result = await client.messageMove(String((uids as number[])[0]), "Archive", { uid: true })
          expect(result).not.toBe(false)
          if (result) {
            expect(result.uidMap?.size).toBe(1)
            expect(result.uidValidity).toBeDefined()
          }
        } finally {
          await client.logout().catch(() => undefined)
        }
      })
    },
    20_000
  )

  it(
    "服务器断开连接：usable 变 false，新连接可以继续同步",
    async () => {
      await withServer(PLUGINS_QRESYNC, async ({ server, port }) => {
        const client = await connect(port)
        await client.mailboxOpen("INBOX")
        const closed = new Promise<void>((resolve) => client.once("close", () => resolve()))
        server.control.disconnect({ user: "testuser" }, { reset: true })
        await closed
        expect(client.usable).toBe(false)

        const next = await connect(port)
        try {
          await next.mailboxOpen("INBOX")
          expect(mailboxOf(next).exists).toBe(2)
        } finally {
          await next.logout().catch(() => undefined)
        }
      })
    },
    20_000
  )

  it(
    "没有 CONDSTORE/QRESYNC 的服务器：客户端不假装能增量",
    async () => {
      await withServer([], async ({ port }) => {
        const client = await connect(port)
        try {
          await client.mailboxOpen("INBOX")
          expect(client.capabilities.has("QRESYNC")).toBe(false)
          expect(client.capabilities.has("CONDSTORE")).toBe(false)
          expect(mailboxOf(client).highestModseq).toBeUndefined()
        } finally {
          await client.logout().catch(() => undefined)
        }
      })
    },
    20_000
  )
})
