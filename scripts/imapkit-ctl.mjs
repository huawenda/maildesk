#!/usr/bin/env node
/**
 * imapkit 手动回放的控制 CLI（走 REST API，不改 IMAP 连接）。
 *
 * 先在一个终端 `npm run imapkit`，再在另一个终端：
 *   node scripts/imapkit-ctl.mjs sessions
 *   node scripts/imapkit-ctl.mjs add INBOX "新邮件" ["正文"]
 *   node scripts/imapkit-ctl.mjs seed INBOX 300 [主题前缀]   （批量灌邮件，测首次同步进度）
 *   node scripts/imapkit-ctl.mjs flag 2 seen|unseen|flagged|unflagged [INBOX]
 *   node scripts/imapkit-ctl.mjs expunge 3|all [INBOX]
 *   node scripts/imapkit-ctl.mjs move 2 Archive [INBOX]
 *   node scripts/imapkit-ctl.mjs reset-uid [INBOX] [keep|renumber|shuffle|offset]
 *   node scripts/imapkit-ctl.mjs mailboxes
 *   node scripts/imapkit-ctl.mjs messages [INBOX]
 *   node scripts/imapkit-ctl.mjs kill <session|all>
 *   node scripts/imapkit-ctl.mjs snapshot
 *
 * 控制端默认连 http://127.0.0.1:8143，可用 IMAPKIT_REST 覆盖。
 */
const BASE = (process.env.IMAPKIT_REST ?? "http://127.0.0.1:8143").replace(/\/$/, "")

async function api(method, path, body) {
  const response = await fetch(BASE + path, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  const text = await response.text()
  let data = null
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      data = text
    }
  }
  if (!response.ok) {
    const message = data?.error ? `${data.error.code}: ${data.error.message}` : text
    throw new Error(`${method} ${path} -> ${response.status} ${message}`)
  }
  return data
}

const encodePath = (path) => encodeURIComponent(path).replace(/%2F/g, "%2F")

async function uidsOf(mailbox) {
  const messages = await api("GET", `/v1/mailboxes/${encodePath(mailbox)}/messages`)
  return messages.map((message) => Number(message.uid))
}

const message = (id, subject, body) =>
  [
    `From: 测试发件人 <sender-${id}@example.com>`,
    "To: 收件人 <testuser@imapkit.local>",
    `Subject: ${subject}`,
    `Message-ID: <${id}@imapkit.local>`,
    "Date: Mon, 01 Dec 2025 10:00:00 +0000",
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="utf-8"',
    "",
    body ?? `这是 imapkit 新增的邮件：${subject}`
  ].join("\r\n") + "\r\n"

const htmlMessage = (id, subject, body) =>
  [
    `From: 测试发件人 <sender-${id}@example.com>`,
    "To: 收件人 <testuser@imapkit.local>",
    `Subject: ${subject}`,
    `Message-ID: <${id}@imapkit.local>`,
    "Date: Mon, 01 Dec 2025 10:00:00 +0000",
    "MIME-Version: 1.0",
    'Content-Type: text/html; charset="utf-8"',
    "",
    `<h1>${subject}</h1><p>${body}</p>`
  ].join("\r\n") + "\r\n"

function usage() {
  console.log(`用法：node scripts/imapkit-ctl.mjs <命令> [...]
  sessions
  add <mailbox> <subject> [body]
  seed <mailbox> <count> [subjectPrefix]
  flag <uid|all> <seen|unseen|flagged|unflagged> [mailbox=INBOX]
  expunge <uid|all> [mailbox=INBOX]
  move <uid> <target> [mailbox=INBOX]
  reset-uid [mailbox=INBOX] [keep|renumber|shuffle|offset]
  mailboxes
  messages [mailbox=INBOX]
  kill <session|all>
  snapshot`)
}

const [command, ...args] = process.argv.slice(2)
if (!command || command === "-h" || command === "--help") {
  usage()
  process.exit(0)
}

try {
  switch (command) {
    case "sessions": {
      console.log(JSON.stringify(await api("GET", "/v1/sessions"), null, 2))
      break
    }
    case "add": {
      const [mailbox = "INBOX", subject = "测试邮件", body] = args
      const result = await api("POST", `/v1/mailboxes/${encodePath(mailbox)}/messages`, {
        raw: message(`manual-${Date.now()}`, subject, body),
        flags: []
      })
      console.log(JSON.stringify(result, null, 2))
      break
    }
    case "seed": {
      const [mailbox = "INBOX", countRaw = "200", prefix = "种子邮件"] = args
      const count = Math.max(1, Math.min(2000, Number(countRaw) || 0))
      const stamp = Date.now()
      const body = "用于验证首次同步正文进度与历史回溯的批量测试内容。".repeat(12)
      for (let index = 0; index < count; index += 1) {
        const id = `seed-${stamp}-${index}`
        await api("POST", `/v1/mailboxes/${encodePath(mailbox)}/messages`, {
          raw: htmlMessage(id, `${prefix} #${index + 1}`, body),
          flags: index % 3 === 0 ? ["\\Seen"] : []
        })
      }
      console.log(JSON.stringify({ mailbox, seeded: count, prefix }, null, 2))
      break
    }
    case "flag": {
      const [uid, action, mailbox = "INBOX"] = args
      if (!uid || !action) throw new Error("需要 uid 和 seen|unseen|flagged|unflagged")
      const map = {
        seen: { flag: "\\Seen", mode: "add" },
        unseen: { flag: "\\Seen", mode: "remove" },
        flagged: { flag: "\\Flagged", mode: "add" },
        unflagged: { flag: "\\Flagged", mode: "remove" }
      }
      const target = map[action]
      if (!target) throw new Error(`未知动作 ${action}`)
      const uids = uid === "all" ? await uidsOf(mailbox) : [Number(uid)]
      const result = await api("POST", `/v1/mailboxes/${encodePath(mailbox)}/messages/flags`, {
        uids,
        flags: [target.flag],
        mode: target.mode
      })
      console.log(JSON.stringify(result, null, 2))
      break
    }
    case "expunge": {
      const [uid, mailbox = "INBOX"] = args
      if (!uid) throw new Error("需要 uid 或 all")
      const uids = uid === "all" ? await uidsOf(mailbox) : [Number(uid)]
      const result = await api("POST", `/v1/mailboxes/${encodePath(mailbox)}/messages/expunge`, {
        uids
      })
      console.log(JSON.stringify(result, null, 2))
      break
    }
    case "move": {
      const [uid, target, mailbox = "INBOX"] = args
      if (!uid || !target) throw new Error("需要 uid 和目标文件夹")
      const result = await api("POST", `/v1/mailboxes/${encodePath(mailbox)}/messages/move`, {
        uids: [Number(uid)],
        target
      })
      console.log(JSON.stringify(result, null, 2))
      break
    }
    case "reset-uid": {
      const [mailbox = "INBOX", uids = "renumber"] = args
      const result = await api("POST", `/v1/mailboxes/${encodePath(mailbox)}/uidvalidity`, { uids })
      console.log(JSON.stringify(result, null, 2))
      break
    }
    case "mailboxes": {
      console.log(JSON.stringify(await api("GET", "/v1/mailboxes"), null, 2))
      break
    }
    case "messages": {
      const [mailbox = "INBOX"] = args
      console.log(
        JSON.stringify(await api("GET", `/v1/mailboxes/${encodePath(mailbox)}/messages`), null, 2)
      )
      break
    }
    case "kill": {
      const [target] = args
      if (!target) throw new Error("需要 session 号或 all")
      const sessions = await api("GET", "/v1/sessions")
      const ids =
        target === "all"
          ? sessions.map((session) => session.session)
          : [Number(target)]
      for (const id of ids) {
        await api("DELETE", `/v1/sessions/${id}`, { reset: true })
      }
      console.log(`已断开 ${ids.length} 个会话`)
      break
    }
    case "snapshot": {
      console.log(JSON.stringify(await api("GET", "/v1/snapshot"), null, 2))
      break
    }
    default:
      usage()
      process.exit(1)
  }
} catch (error) {
  console.error(String(error.message ?? error))
  process.exit(1)
}
