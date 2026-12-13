#!/usr/bin/env node
/**
 * imapkit 手动回放服务器（本地假 IMAP，进程内数据，不碰真实邮箱）。
 *
 * 用途：在没有 Gmail/Outlook/Dovecot 账户时验证 QRESYNC、UIDVALIDITY 重置、
 * 无 UIDPLUS 的 MOVE 与断线重连。配合 scripts/imapkit-ctl.mjs 在另一个终端
 * 修改服务器状态（来新邮件、删邮件、改 UIDVALIDITY、踢会话）。
 *
 * 启动：
 *   npm run imapkit
 *
 * 在 MailDesk 里添加账户：
 *   IMAP 服务器 127.0.0.1  端口 1143  加密「不加密」
 *   用户名 testuser  密码 testpass
 *
 * 环境变量（都有默认值）：
 *   IMAPKIT_PORT       IMAP 端口，默认 1143
 *   IMAPKIT_REST_PORT  控制 API 端口，默认 8143（仅监听 127.0.0.1）
 *   IMAPKIT_PLUGINS    插件列表，默认 ENABLE,CONDSTORE,QRESYNC,IDLE,MOVE
 *                      （默认不加载 UIDPLUS，用来走 pending_move 路径；
 *                        需要 COPYUID 时加 UIDPLUS）
 *
 * 数据只存在内存里，进程退出即清空。
 */
import imapkit from "imapkit"

const IMAP_PORT = Number(process.env.IMAPKIT_PORT ?? 1143)
const REST_PORT = Number(process.env.IMAPKIT_REST_PORT ?? 8143)
const PLUGINS = String(process.env.IMAPKIT_PLUGINS ?? "ENABLE,CONDSTORE,QRESYNC,IDLE,MOVE")
  .split(",")
  .map((name) => name.trim())
  .filter(Boolean)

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
    body
  ].join("\r\n") + "\r\n"

const storage = {
  INBOX: {
    messages: [
      { raw: message("seed-1", "种子邮件 1", "这是 imapkit 的第一封种子邮件。"), flags: [] },
      { raw: message("seed-2", "种子邮件 2", "第二封，用来测试已读同步。"), flags: ["\\Seen"] },
      { raw: message("seed-3", "种子邮件 3", "第三封，用来测试删除与移动。"), flags: [] }
    ]
  },
  "": {
    folders: {
      Archive: {},
      Sent: { "special-use": "\\Sent" },
      Trash: { "special-use": "\\Trash" }
    }
  }
}

const server = imapkit({
  plugins: PLUGINS,
  storage,
  // 登录/命令流水：手测时用 GET /v1/journal?type=imap 排查「测试连接」失败
  journal: true,
  rest: { port: REST_PORT, host: "127.0.0.1" }
})

await server.start(IMAP_PORT, "127.0.0.1")

console.log("imapkit 已启动")
console.log(`  IMAP       127.0.0.1:${IMAP_PORT}  (不加密)`)
console.log(`  控制 API   http://127.0.0.1:${REST_PORT}`)
console.log(`  账号       testuser / testpass`)
console.log(`  插件       ${PLUGINS.join(", ") || "(none)"}`)
console.log("")
console.log("修改服务器状态（另开终端）：")
console.log("  node scripts/imapkit-ctl.mjs sessions")
console.log("  node scripts/imapkit-ctl.mjs add INBOX \"新邮件\"")
console.log("  node scripts/imapkit-ctl.mjs flag 1 seen")
console.log("  node scripts/imapkit-ctl.mjs expunge 3")
console.log("  node scripts/imapkit-ctl.mjs move 2 Archive")
console.log("  node scripts/imapkit-ctl.mjs reset-uid INBOX")
console.log("  node scripts/imapkit-ctl.mjs kill all")
console.log("")
console.log("Ctrl+C 退出（内存数据清空）")

const shutdown = async () => {
  await server.stop().catch(() => undefined)
  process.exit(0)
}
process.on("SIGINT", shutdown)
process.on("SIGTERM", shutdown)
