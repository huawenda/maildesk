import { app } from "electron"
import { lookup } from "node:dns/promises"
import { mkdir, writeFile } from "node:fs/promises"
import net from "node:net"
import os from "node:os"
import { join } from "node:path"
import tls from "node:tls"
import { ImapFlow } from "imapflow"
import type { ListResponse, MessageStructureObject, StatusObject } from "imapflow"
import type {
  DiagnosticCheck,
  DiagnosticDetail,
  DiagnosticFeature,
  DiagnosticLatency,
  DiagnosticProgress,
  DiagnosticReport,
  DiagnosticStatus,
  DiagnosticThroughput
} from "@shared/types"
import { ipcError } from "@shared/errors"
import { getAccount } from "../db/accounts"
import { getSettings } from "../db/settings"
import { openPassword } from "../security/credentials"
import { buildImapOptions } from "../sync/connection"
import { collectAttachmentParts, collectTextParts } from "../sync/parse"

/**
 * 通用 IMAP 服务器健康诊断：只用标准命令（CAPABILITY / LIST / STATUS / SELECT / FETCH / NOOP /
 * ID / QUOTA / 额外会话），不依赖具体服务商，也不修改任何邮件。
 *
 * 每一步都单独计时并输出结构化 check；报告同时写 `.log`（人读）与 `.json`（机器读）到日志目录，
 * 方便带走 / 对比。弱网排查时优先看：DNS/TCP/TLS 耗时、NOOP 抖动、FETCH/下载速度、额外会话上限。
 */

const TRANSFER_LIMIT = 512 * 1024
const NOOP_SAMPLES = 8
const NOOP_GAP = 200
const EXTRA_SESSIONS = 3
const TOTAL_STEPS = 15

let active: { cancelled: boolean } | null = null

export function cancelDiagnostics(): boolean {
  if (!active) return false
  active.cancelled = true
  return true
}

interface ProbeContext {
  checks: DiagnosticCheck[]
  emit: (progress: DiagnosticProgress) => void
  token: { cancelled: boolean }
  step: number
}

const now = (): number => Date.now()

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** 关连接最多等 3s：弱网下 logout 的 BYE 可能永远等不到，别让诊断卡在收尾。 */
async function closeClient(client: ImapFlow | null): Promise<void> {
  if (!client) return
  try {
    await Promise.race([client.logout(), sleep(3_000)])
  } catch {
    /* 连接可能已经断了 */
  }
}

function cleanError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.replace(/\s+/g, " ").trim().slice(0, 600)
}

function assertActive(ctx: ProbeContext): void {
  if (ctx.token.cancelled) throw new Error("diagnostics canceled")
}

function detail(label: string, value: unknown): DiagnosticDetail {
  if (value === null || value === undefined) return { label, value: "—" }
  if (typeof value === "bigint") return { label, value: String(value) }
  if (typeof value === "object") {
    try {
      return { label, value: JSON.stringify(value) }
    } catch {
      return { label, value: String(value) }
    }
  }
  return { label, value: String(value) }
}

/**
 * 记录一项检查：计时、推进度、失败转成 fail（异常不打断整轮诊断，除非是取消）。
 * 返回 fn 的 value，供阶段之间复用（客户端、延迟样本、下载速度等）。
 */
async function record<T>(
  ctx: ProbeContext,
  id: string,
  group: string,
  label: string,
  fn: () => Promise<{
    value?: T
    status?: DiagnosticStatus
    summary: string
    details?: DiagnosticDetail[]
    ms?: number
  }>
): Promise<T | undefined> {
  assertActive(ctx)
  ctx.step += 1
  ctx.emit({ stage: id, label, index: ctx.step, total: TOTAL_STEPS })
  const startedAt = now()
  try {
    const result = await fn()
    const check: DiagnosticCheck = {
      id,
      group,
      label,
      status: result.status ?? "ok",
      ms: result.ms ?? now() - startedAt,
      summary: result.summary,
      details: result.details
    }
    ctx.checks.push(check)
    ctx.emit({ stage: id, label, index: ctx.step, total: TOTAL_STEPS, check })
    return result.value
  } catch (error) {
    if (ctx.token.cancelled) throw error
    const check: DiagnosticCheck = {
      id,
      group,
      label,
      status: "fail",
      ms: now() - startedAt,
      summary: cleanError(error)
    }
    ctx.checks.push(check)
    ctx.emit({ stage: id, label, index: ctx.step, total: TOTAL_STEPS, check })
    return undefined
  }
}

async function tcpProbe(host: string, port: number): Promise<{
  ms: number
  localAddress?: string
  remoteAddress?: string
  family?: string
}> {
  const startedAt = now()
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port })
    const timer = setTimeout(() => {
      socket.destroy()
      reject(new Error("TCP 连接超时（15s）"))
    }, 15_000)
    socket.once("connect", () => {
      clearTimeout(timer)
      const result = {
        ms: now() - startedAt,
        localAddress: socket.localAddress,
        remoteAddress: socket.remoteAddress,
        family: String(socket.remoteFamily ?? "")
      }
      socket.destroy()
      resolve(result)
    })
    socket.once("error", (error) => {
      clearTimeout(timer)
      socket.destroy()
      reject(error)
    })
  })
}

interface TlsProbeResult {
  ms: number
  protocol: string
  cipher: string
  authorized: boolean
  authorizationError: string | null
  alpn: string | null
  remoteAddress?: string
  certificate: {
    subject: string
    issuer: string
    validFrom: string
    validTo: string
    daysLeft: number | null
    serial: string
    fingerprint256: string
    san: string
  }
}

async function tlsProbe(host: string, port: number, rejectUnauthorized: boolean): Promise<TlsProbeResult> {
  const startedAt = now()
  return new Promise((resolve, reject) => {
    const socket = tls.connect({
      host,
      port,
      servername: host,
      rejectUnauthorized,
      timeout: 15_000
    })
    const timer = setTimeout(() => {
      socket.destroy()
      reject(new Error("TLS 握手超时（15s）"))
    }, 15_000)
    socket.once("secureConnect", () => {
      clearTimeout(timer)
      try {
        const cipher = socket.getCipher()
        const cert = socket.getPeerCertificate(true)
        const validTo = cert?.valid_to ? new Date(cert.valid_to) : null
        resolve({
          ms: now() - startedAt,
          protocol: socket.getProtocol() ?? "unknown",
          cipher: cipher?.name ?? "unknown",
          authorized: socket.authorized,
          authorizationError: socket.authorizationError ? String(socket.authorizationError) : null,
          alpn: socket.alpnProtocol || null,
          remoteAddress: socket.remoteAddress,
          certificate: {
            subject: cert?.subject ? JSON.stringify(cert.subject) : "—",
            issuer: cert?.issuer ? JSON.stringify(cert.issuer) : "—",
            validFrom: cert?.valid_from ?? "—",
            validTo: cert?.valid_to ?? "—",
            daysLeft: validTo ? Math.floor((validTo.getTime() - now()) / 86_400_000) : null,
            serial: cert?.serialNumber ?? "—",
            fingerprint256: cert?.fingerprint256 ?? "—",
            san: cert?.subjectaltname ?? "—"
          }
        })
      } catch (error) {
        reject(error)
      } finally {
        socket.destroy()
      }
    })
    socket.once("error", (error) => {
      clearTimeout(timer)
      socket.destroy()
      reject(error)
    })
  })
}

function capabilityList(client: ImapFlow): string[] {
  const list: string[] = []
  for (const [key, value] of client.capabilities) {
    list.push(typeof value === "number" ? `${key}=${value}` : key)
  }
  return list.sort((a, b) => a.localeCompare(b))
}

const AUTH_MECHS = ["PLAIN", "LOGIN", "CRAM-MD5", "DIGEST-MD5", "XOAUTH2", "OAUTH2", "NTLM", "GSSAPI"]

function buildFeatures(client: ImapFlow): DiagnosticFeature[] {
  const caps = client.capabilities
  const features: DiagnosticFeature[] = []
  const add = (id: string, label: string, supported = caps.has(id), value?: string) =>
    features.push({ id, label, supported, value })

  add("IMAP4rev1", "IMAP4rev1")
  add("IMAP4rev2", "IMAP4rev2")
  add("IDLE", "IDLE 推送")
  add("UIDPLUS", "UIDPLUS（UID 语义更可靠）")
  add("MOVE", "MOVE（移动不重下）")
  add("CONDSTORE", "CONDSTORE（modseq 增量）")
  add("QRESYNC", "QRESYNC（快速重同步）")
  add("ESEARCH", "ESEARCH（搜索更快）")
  add("NAMESPACE", "NAMESPACE")
  add("SPECIAL-USE", "SPECIAL-USE（系统文件夹识别）")
  add("LITERAL+", "LITERAL+（大附件更省往返）")
  add("SASL-IR", "SASL-IR")
  add("STARTTLS", "STARTTLS")
  add("COMPRESS=DEFLATE", "COMPRESS=DEFLATE（压缩传输）")
  add("BINARY", "BINARY（免 base64 传输）")
  add("SORT", "SORT")
  add("THREAD", "THREAD", [...caps.keys()].some((key) => key.startsWith("THREAD=")))
  add("UTF8=ACCEPT", "UTF8=ACCEPT（UTF-8 文件夹名）")
  add("METADATA", "METADATA")
  add("QUOTA", "QUOTA（容量限额）")
  add("APPENDLIMIT", "APPENDLIMIT（单封上限）")
  add("UNSELECT", "UNSELECT")
  add("ENABLE", "ENABLE")
  add("ID", "ID（服务器标识）")
  add("STATUS=SIZE", "STATUS=SIZE（邮箱容量）")
  add("X-GM-EXT-1", "Gmail 扩展")
  add("OBJECTID", "OBJECTID")

  const thread = [...caps.keys()].find((key) => key.startsWith("THREAD="))
  if (thread) {
    const feature = features.find((item) => item.id === "THREAD")
    if (feature) feature.value = thread.slice("THREAD=".length)
  }
  const appendLimit = caps.get("APPENDLIMIT")
  if (typeof appendLimit === "number") {
    const feature = features.find((item) => item.id === "APPENDLIMIT")
    if (feature) feature.value = `${Math.round(appendLimit / 1024 / 1024)} MB`
  }
  for (const mech of AUTH_MECHS) {
    add(`AUTH=${mech}`, `认证：${mech}`, caps.has(`AUTH=${mech}`))
  }
  return features
}

function statusDetails(status: StatusObject): DiagnosticDetail[] {
  return [
    detail("邮件数 messages", status.messages),
    detail("未读 unseen", status.unseen),
    detail("UIDNEXT", status.uidNext),
    detail("UIDVALIDITY", status.uidValidity),
    detail("HIGHESTMODSEQ", status.highestModseq),
    detail("邮箱体积 size", status.size)
  ]
}

function folderDetail(folder: ListResponse): DiagnosticDetail {
  const flags = [...folder.flags].join(",")
  return detail(
    folder.path,
    [folder.delimiter ? `分隔符 ${folder.delimiter}` : "", folder.specialUse ?? "", flags]
      .filter(Boolean)
      .join(" · ")
  )
}

function summarizeFolders(folders: ListResponse[]): DiagnosticDetail[] {
  return folders.slice(0, 30).map(folderDetail)
}





function stamp(): string {
  const date = new Date()
  const pad = (value: number) => String(value).padStart(2, "0")
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`
}

function renderLog(report: DiagnosticReport): string {
  const lines: string[] = []
  lines.push("=== MailDesk 服务器健康诊断 ===")
  lines.push(`生成时间：${new Date(report.generatedAt).toISOString()}（耗时 ${report.durationMs} ms）`)
  lines.push(`账户：${report.account.email}（${report.account.host}:${report.account.port} · ${report.account.security}）`)
  lines.push(`应用：${report.environment.appVersion} · Electron ${report.environment.electron} · Node ${report.environment.node}`)
  lines.push(`系统：${report.environment.platform} ${report.environment.osRelease} ${report.environment.arch} · ${report.environment.timezone}`)
  lines.push("")
  lines.push(
    `结果：ok ${report.summary.ok} · warn ${report.summary.warn} · fail ${report.summary.fail} · skip ${report.summary.skip}` +
      (report.canceled ? "（已取消）" : "")
  )
  lines.push("")
  for (const check of report.checks) {
    lines.push(`[${check.status.toUpperCase()}] ${check.group} / ${check.label}（${check.ms ?? 0} ms）`)
    lines.push(`  ${check.summary}`)
    for (const item of check.details ?? []) lines.push(`  - ${item.label}: ${item.value}`)
    lines.push("")
  }
  lines.push("能力（CAPABILITY）：")
  lines.push("  " + (report.capabilities.join(" ") || "—"))
  lines.push("")
  lines.push("特性：")
  for (const feature of report.features) {
    lines.push(`  ${feature.supported ? "✓" : "✗"} ${feature.label}${feature.value ? ` = ${feature.value}` : ""}`)
  }
  if (report.latency) {
    lines.push("")
    lines.push(
      `NOOP 延迟：min ${report.latency.min ?? "—"} / avg ${report.latency.avg ?? "—"} / max ${report.latency.max ?? "—"} ms · 抖动 ${report.latency.jitter ?? "—"} ms · 失败 ${report.latency.failures}`
    )
    lines.push("  samples: " + report.latency.samples.join(", "))
  }
  if (report.throughput) {
    lines.push("")
    lines.push(
      `传输速度：${(report.throughput.bytesPerSecond / 1024).toFixed(1)} KB/s（${report.throughput.bytes} bytes / ${report.throughput.ms} ms，part ${report.throughput.part}${report.throughput.filename ? `，${report.throughput.filename}` : ""}）`
    )
  }
  lines.push("")
  lines.push(`完整 JSON：${report.jsonPath}`)
  return lines.join("\n")
}

/** 跑一次诊断；emit 负责把进度转成 IPC 事件。 */
export async function runDiagnostics(
  accountId: string,
  emit: (progress: DiagnosticProgress) => void
): Promise<DiagnosticReport> {
  if (active) throw ipcError("bad-request", "诊断已经在运行")
  const account = getAccount(accountId)
  if (!account) throw ipcError("not-found", "账户不存在")
  const password = await openPassword(accountId)
  if (!password) throw ipcError("auth", "账户缺少授权码，请重新填写密码")

  const token = { cancelled: false }
  active = token
  const startedAt = now()
  const ctx: ProbeContext = { checks: [], emit, token, step: 0 }
  const target = {
    host: account.imapHost,
    port: account.imapPort,
    security: account.security,
    username: account.username || account.email
  }

  let client: ImapFlow | null = null
  let capabilities: string[] = []
  let features: DiagnosticFeature[] = []
  let latency: DiagnosticLatency | null = null
  let throughput: DiagnosticThroughput | null = null

  emit({ stage: "start", label: "开始诊断", index: 0, total: TOTAL_STEPS })

  try {
    await record(ctx, "environment", "环境与账户", "账户参数", async () => ({
      summary: `${account.imapHost}:${account.imapPort} · ${account.security}`,
      details: [
        detail("邮箱", account.email),
        detail("显示名", account.displayName),
        detail("登录名", target.username),
        detail("加密方式", account.security),
        detail("应用版本", app.getVersion()),
        detail("平台", `${process.platform} ${process.arch}`),
        detail("时区", Intl.DateTimeFormat().resolvedOptions().timeZone),
        detail("语言", app.getLocale())
      ]
    }))

    const addresses = await record(ctx, "dns", "连接链路", "DNS 解析", async () => {
      const started = now()
      const result = await lookup(account.imapHost, { all: true, verbatim: true })
      return {
        ms: now() - started,
        value: result,
        summary: result.length > 0 ? `解析到 ${result.length} 个地址` : "没有解析结果",
        details: result.map((item) => detail(`IPv${item.family}`, item.address))
      }
    })

    await record(ctx, "tcp", "连接链路", "TCP 连接", async () => {
      const result = await tcpProbe(account.imapHost, account.imapPort)
      return {
        ms: result.ms,
        summary: `已连接 ${result.remoteAddress ?? account.imapHost}:${account.imapPort}`,
        details: [
          detail("远端地址", result.remoteAddress),
          detail("本地地址", result.localAddress),
          detail("地址族", result.family),
          detail("DNS 解析结果", addresses?.map((item) => item.address).join(", "))
        ]
      }
    })

    if (account.security === "none") {
      await record(ctx, "tls", "连接链路", "TLS 握手", async () => ({
        status: "skip",
        summary: "当前账户选择「不加密」，跳过 TLS 测试",
        details: [detail("提示", "如果服务器其实支持 TLS，建议改用 TLS/STARTTLS")]
      }))
    } else if (account.security === "starttls" || account.security === "starttls-insecure") {
      await record(ctx, "tls", "连接链路", "TLS 握手", async () => ({
        status: "skip",
        summary: "STARTTLS 在 IMAP 握手阶段升级，见「IMAP 连接」里的 TLS 信息",
        details: [detail("加密方式", account.security)]
      }))
    } else {
      const verify = account.security === "tls"
      await record(ctx, "tls", "连接链路", "TLS 握手", async () => {
        try {
          const result = await tlsProbe(account.imapHost, account.imapPort, verify)
          return {
            ms: result.ms,
            status: verify ? "ok" : "warn",
            summary: verify
              ? `TLS ${result.protocol} · 证书已校验证`
              : `TLS ${result.protocol} · 证书未校验（账户配置为忽略证书）`,
            details: [
              detail("协议", result.protocol),
              detail("加密套件", result.cipher),
              detail("ALPN", result.alpn),
              detail("证书是否受信", result.authorized),
              detail("证书错误", result.authorizationError),
              detail("证书主题", result.certificate.subject),
              detail("签发者", result.certificate.issuer),
              detail("有效期", `${result.certificate.validFrom} → ${result.certificate.validTo}`),
              detail("剩余天数", result.certificate.daysLeft),
              detail("SAN", result.certificate.san),
              detail("序列号", result.certificate.serial),
              detail("SHA-256 指纹", result.certificate.fingerprint256),
              detail("远端地址", result.remoteAddress)
            ]
          }
        } catch (error) {
          if (!verify) throw error
          // 校验证书失败时再用「不校验」抓一次证书，让报告能说明到底是自签名、过期还是域名不匹配
          let insecure: TlsProbeResult | null = null
          try {
            insecure = await tlsProbe(account.imapHost, account.imapPort, false)
          } catch {
            insecure = null
          }
          return {
            status: "fail",
            summary: "证书校验失败：" + cleanError(error),
            details: insecure
              ? [
                  detail("证书主题", insecure.certificate.subject),
                  detail("签发者", insecure.certificate.issuer),
                  detail("有效期", `${insecure.certificate.validFrom} → ${insecure.certificate.validTo}`),
                  detail("剩余天数", insecure.certificate.daysLeft),
                  detail("SAN", insecure.certificate.san),
                  detail("授权错误", insecure.authorizationError),
                  detail("建议", "公司自建服务器可改用「TLS · 忽略证书」，或把公司根证书导入 Windows 受信任根")
                ]
              : undefined
          }
        }
      })
    }

    const connected = await record(ctx, "imap", "IMAP 服务", "IMAP 连接与登录", async () => {
      const started = now()
      const instance = new ImapFlow(
        buildImapOptions(target, password, {
          includeMailboxes: true,
          disableAutoIdle: true,
          connectionTimeout: 20_000,
          greetingTimeout: 20_000,
          socketTimeout: 60_000
        })
      )
      try {
        await instance.connect()
      } catch (error) {
        await closeClient(instance)
        throw error
      }
      const tlsInfo = instance.tls
      const id = instance.serverInfo
      return {
        ms: now() - started,
        value: instance,
        summary: `登录成功 · ${instance.capabilities.size} 项能力 · ${instance.secureConnection || account.security === "none" ? "连接状态正常" : "未加密"}`,
        details: [
          detail("authenticated", instance.authenticated),
          detail("secureConnection", instance.secureConnection),
          detail("TLS 协议", tlsInfo ? tlsInfo.version : "—"),
          detail("TLS 加密套件", tlsInfo ? tlsInfo.name : "—"),
          detail("TLS 是否受信", tlsInfo ? tlsInfo.authorized : "—"),
          detail("服务器 ID", id && Object.keys(id).length > 0 ? id : "—"),
          detail("问候/登录耗时", `${now() - started} ms`)
        ]
      }
    })
    if (!connected) throw new Error("IMAP 登录失败，后续检查跳过")
    client = connected
    const current = connected

    capabilities = capabilityList(current)
    features = buildFeatures(current)
    await record(ctx, "capabilities", "IMAP 服务", "能力清单 CAPABILITY", async () => ({
      summary: `${capabilities.length} 项能力`,
      details: [
        detail("原始能力", capabilities.join(" ")),
        detail("支持 IDLE", current.capabilities.has("IDLE")),
        detail("支持 UIDPLUS", current.capabilities.has("UIDPLUS")),
        detail("支持 MOVE", current.capabilities.has("MOVE")),
        detail("支持 CONDSTORE", current.capabilities.has("CONDSTORE")),
        detail("支持 QRESYNC", current.capabilities.has("QRESYNC"))
      ]
    }))

    await record(ctx, "namespace", "IMAP 服务", "命名空间 NAMESPACE", async () => ({
      summary: current.namespace
        ? `个人命名空间前缀「${current.namespace.prefix || "空"}」，分隔符「${current.namespace.delimiter ?? "NIL"}」`
        : "服务器未提供 NAMESPACE（按 LIST 结果推断）",
      details: [
        detail("namespace", current.namespaces),
        detail("推断分隔符", current.namespace?.delimiter ?? "—")
      ]
    }))

    await record(ctx, "folders", "文件夹", "LIST 文件夹清单", async () => {
      const started = now()
      const list = await current.list()
      const containers = list.filter((folder) => folder.flags.has("\\Noselect")).length
      return {
        ms: now() - started,
        value: list,
        summary: `${list.length} 个文件夹（${containers} 个容器）`,
        details: [
          detail("文件夹数", list.length),
          detail("容器数（\\Noselect）", containers),
          detail("分隔符", list[0]?.delimiter ?? "—"),
          ...summarizeFolders(list)
        ]
      }
    })

    await record(ctx, "inbox-status", "文件夹", "INBOX STATUS", async () => {
      const started = now()
      const caps = current.capabilities
      const status = await current.status("INBOX", {
        messages: true,
        unseen: true,
        uidNext: true,
        uidValidity: true,
        // 只请求服务器声明支持的项：老服务器/QQ 对未知 STATUS 项会整条命令 BAD
        ...(caps.has("CONDSTORE") || caps.has("IMAP4rev2") ? { highestModseq: true } : {}),
        ...(caps.has("STATUS=SIZE") || caps.has("IMAP4rev2") ? { size: true } : {})
      })
      if (!status) {
        return { status: "warn", summary: "服务器没有返回 INBOX 状态", details: [] }
      }
      return {
        ms: now() - started,
        summary: `INBOX ${status.messages ?? "?"} 封 · 未读 ${status.unseen ?? "?"}`,
        details: statusDetails(status)
      }
    })

    const inbox = await record(ctx, "select", "文件夹", "SELECT INBOX", async () => {
      const started = now()
      const mailbox = await current.mailboxOpen("INBOX")
      return {
        ms: now() - started,
        value: mailbox,
        summary: `已选中 INBOX · ${mailbox.exists} 封 · UIDNEXT ${mailbox.uidNext}`,
        details: [
          detail("邮件数", mailbox.exists),
          detail("UIDVALIDITY", mailbox.uidValidity),
          detail("UIDNEXT", mailbox.uidNext),
          detail("只读", mailbox.readOnly ?? false),
          detail("HIGHESTMODSEQ", mailbox.highestModseq),
          detail("永久标志", [...(mailbox.permanentFlags ?? [])].join(",")),
          detail("READ-ONLY 原因", mailbox.readOnly ? "服务器返回只读" : "—")
        ]
      }
    })

    if (inbox) {
      latency = (await record(ctx, "noop", "性能", "NOOP 延迟与抖动", async () => {
        const samples: number[] = []
        let failures = 0
        for (let index = 0; index < NOOP_SAMPLES; index += 1) {
          assertActive(ctx)
          const started = now()
          try {
            await current.noop()
            samples.push(now() - started)
          } catch {
            failures += 1
          }
          await sleep(NOOP_GAP)
        }
        const min = samples.length ? Math.min(...samples) : null
        const max = samples.length ? Math.max(...samples) : null
        const avg = samples.length ? Math.round(samples.reduce((sum, value) => sum + value, 0) / samples.length) : null
        const jitter =
          samples.length > 1
            ? Math.round(
                samples.slice(1).reduce((sum, value, index) => sum + Math.abs(value - samples[index]), 0) /
                  (samples.length - 1)
              )
            : null
        const result: DiagnosticLatency = { samples, min, avg, max, jitter, failures }
        return {
          value: result,
          status: failures === 0 ? "ok" : failures >= NOOP_SAMPLES / 2 ? "fail" : "warn",
          summary: `${NOOP_SAMPLES} 次 NOOP · 平均 ${avg ?? "—"} ms · 抖动 ${jitter ?? "—"} ms · 失败 ${failures}`,
          details: [
            detail("样本（ms）", samples.join(", ")),
            detail("最小 / 平均 / 最大", `${min ?? "—"} / ${avg ?? "—"} / ${max ?? "—"} ms`),
            detail("抖动（相邻差值均值）", `${jitter ?? "—"} ms`),
            detail("失败次数", failures)
          ]
        }
      })) ?? null
    }

    const latest = await record(ctx, "fetch", "性能", "FETCH 单封头部", async () => {
      const uid = Number(inbox?.uidNext ?? 1) - 1
      if (!inbox || uid < 1) {
        return { status: "skip", summary: "INBOX 为空，跳过 FETCH 测试" }
      }
      const started = now()
      const message = await current.fetchOne(
        String(uid),
        {
          envelope: true,
          flags: true,
          internalDate: true,
          size: true,
          bodyStructure: true,
          headers: ["to", "cc"]
        },
        { uid: true }
      )
      if (!message) {
        return { status: "warn", summary: `UID ${uid} 没有返回邮件` }
      }
      const attachments = collectAttachmentParts(message.bodyStructure).length
      return {
        ms: now() - started,
        value: { uid, message },
        summary: `UID ${uid} · ${message.envelope?.subject ?? "(无主题)"}`,
        details: [
          detail("UID", uid),
          detail("主题", message.envelope?.subject),
          detail("发件人", message.envelope?.from?.[0]?.address),
          detail("日期", message.internalDate),
          detail("大小", message.size),
          detail("附件 part 数", attachments),
          detail("BODYSTRUCTURE", message.bodyStructure ? "已返回" : "无")
        ]
      }
    })

    if (latest) {
      throughput = (await record(ctx, "transfer", "性能", "正文 / 附件传输", async () => {
        const structure = latest.message.bodyStructure as MessageStructureObject | undefined
        const attachments = structure ? collectAttachmentParts(structure) : []
        const texts = structure ? collectTextParts(structure) : []
        const attachment = attachments
          .filter((item) => item.size === null || item.size <= 20 * 1024 * 1024)
          .sort((a, b) => (a.size ?? 0) - (b.size ?? 0))[0]
        const text = texts[0]
        // TextPart 用 id / html，没有 part / mime：以前直接取 pick.part，报告里就成了 undefined
        const pick = attachment
          ? { part: attachment.part, mime: attachment.mime, filename: attachment.filename }
          : text
            ? { part: text.id, mime: text.html ? "text/html" : "text/plain", filename: null }
            : null
        if (!pick) return { status: "skip", summary: "这封邮件没有可测的正文/附件 part" }
        const started = now()
        const download = await current.download(String(latest.uid), pick.part, {
          uid: true,
          maxBytes: TRANSFER_LIMIT,
          chunkSize: 64 * 1024,
          binary: current.capabilities.has("BINARY") || current.capabilities.has("IMAP4rev2")
        })
        if (!download?.content) return { status: "warn", summary: "服务器没有返回下载流" }
        let bytes = 0
        await new Promise<void>((resolve, reject) => {
          const stream = download.content
          stream.on("data", (chunk: Buffer) => {
            bytes += chunk.length
            if (bytes >= TRANSFER_LIMIT) {
              stream.destroy()
              resolve()
            }
          })
          stream.once("end", () => resolve())
          stream.once("close", () => resolve())
          stream.once("error", (error) => reject(error))
        })
        const elapsed = Math.max(1, now() - started)
        const result: DiagnosticThroughput = {
          bytes,
          ms: elapsed,
          bytesPerSecond: Math.round((bytes / elapsed) * 1000),
          part: pick.part,
          filename: pick.filename ?? undefined
        }
        return {
          value: result,
          summary: `${(result.bytesPerSecond / 1024).toFixed(1)} KB/s（${bytes} bytes / ${elapsed} ms）`,
          details: [
            detail("part", pick.part),
            detail("类型", pick.mime ?? "—"),
            detail("文件名", pick.filename ?? "—"),
            detail("下载字节", bytes),
            detail("耗时", `${elapsed} ms`),
            detail("速度", `${(result.bytesPerSecond / 1024).toFixed(1)} KB/s`),
            detail("上限", `${Math.round(TRANSFER_LIMIT / 1024)} KB（诊断只取这一段）`)
          ]
        }
      })) ?? null
    }

    await record(ctx, "quota", "IMAP 服务", "QUOTA 容量", async () => {
      if (!current.capabilities.has("QUOTA")) {
        return { status: "skip", summary: "服务器未声明 QUOTA" }
      }
      const started = now()
      try {
        const quota = await current.getQuota()
        if (!quota) return { status: "warn", summary: "服务器没有返回配额" }
        return {
          ms: now() - started,
          summary: "已返回配额",
          details: Object.entries(quota).map(([key, value]) => {
            if (!value || typeof value !== "object") return detail(key, value)
            const item = value as { usage?: number; limit?: number; status?: string }
            return detail(
              key,
              `${item.usage ?? "?"} / ${item.limit ?? "?"}${item.status ? ` (${item.status})` : ""}`
            )
          })
        }
      } catch (error) {
        return {
          status: "warn",
          summary: "QUOTA 查询失败：" + cleanError(error),
          details: [detail("提示", "服务器声明了 QUOTA，但当前邮箱没有可读配额（有些服务商只对管理员开放）")]
        }
      }
    })

    await record(ctx, "sessions", "并发", "额外会话上限", async () => {
      const results: string[] = []
      let ok = 0
      let consecutiveFailures = 0
      for (let index = 0; index < EXTRA_SESSIONS; index += 1) {
        assertActive(ctx)
        const started = now()
        const extra = new ImapFlow(
          buildImapOptions(target, password, {
            includeMailboxes: false,
            disableAutoIdle: true,
            connectionTimeout: 15_000,
            greetingTimeout: 15_000,
            socketTimeout: 30_000
          })
        )
        try {
          await extra.connect()
          ok += 1
          results.push(`会话 ${index + 2}：成功（${now() - started} ms）`)
          consecutiveFailures = 0
        } catch (error) {
          consecutiveFailures += 1
          results.push(`会话 ${index + 2}：失败（${now() - started} ms）— ${cleanError(error)}`)
        } finally {
          await closeClient(extra)
        }
        // 第一次失败就停：继续加压可能把主连接也踢掉，而且已经知道上限了
        if (consecutiveFailures >= 1) break
      }
      return {
        status: ok === EXTRA_SESSIONS ? "ok" : ok > 0 ? "warn" : "fail",
        summary:
          ok === EXTRA_SESSIONS
            ? `额外 ${EXTRA_SESSIONS} 条会话全部成功（共 ${EXTRA_SESSIONS + 1} 条）`
            : `额外会话成功 ${ok} 条后达到服务器上限`,
        details: [
          detail("测试方式", `主连接之外依次再开最多 ${EXTRA_SESSIONS} 条，首次失败即停`),
          detail("注意", "测试时后台同步/正文链可能已占用会话，这里测到的额外数量是最小值"),
          ...results.map((item, index) => detail(`第 ${index + 1} 次`, item))
        ]
      }
    })

    assertActive(ctx)
  } catch (error) {
    if (!token.cancelled) {
      // 致命错误（通常是 IMAP 登录失败）：保留已完成的检查，补一条失败项
      if (!ctx.checks.some((check) => check.id === "imap")) {
        ctx.checks.push({
          id: "fatal",
          group: "IMAP 服务",
          label: "诊断中断",
          status: "fail",
          summary: cleanError(error)
        })
      }
    }
  } finally {
    await closeClient(client)
    active = null
  }

  const summary = { ok: 0, warn: 0, fail: 0, skip: 0 }
  for (const check of ctx.checks) summary[check.status] += 1

  const base = `diagnostics-${stamp()}`
  const dir = join(app.getPath("userData"), "logs")
  await mkdir(dir, { recursive: true })
  const jsonPath = join(dir, `${base}.json`)
  const logPath = join(dir, `${base}.log`)

  const report: DiagnosticReport = {
    generatedAt: startedAt,
    durationMs: now() - startedAt,
    canceled: token.cancelled || undefined,
    account: {
      id: account.id,
      email: account.email,
      displayName: account.displayName,
      host: account.imapHost,
      port: account.imapPort,
      security: account.security,
      username: target.username
    },
    environment: {
      appVersion: app.getVersion(),
      electron: process.versions.electron ?? "—",
      node: process.versions.node,
      chrome: process.versions.chrome ?? "—",
      platform: process.platform,
      arch: process.arch,
      osRelease: os.release(),
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      locale: app.getLocale(),
      connection: {
        connectionTimeout: 30_000,
        greetingTimeout: 30_000,
        socketTimeout: 120_000,
        bodySocketTimeout: 90_000,
        bodyConcurrency: getSettings().bodyConcurrency
      }
    },
    checks: ctx.checks,
    capabilities,
    features,
      latency: latency ?? null,
      throughput: throughput ?? null,
    summary,
    logPath,
    jsonPath
  }

  await writeFile(jsonPath, JSON.stringify(report, null, 2), "utf8")
  await writeFile(logPath, renderLog(report), "utf8")
  return report
}
