import { ImapFlow } from "imapflow"
import type { AccountInput, DiscoveredFolder, DiscoveryResult } from "@shared/types"
import { folderRoleOf } from "@shared/folder-role"
import { buildImapOptions } from "../sync/connection"
import { mapImapError } from "./probe"
import { logger } from "../log"

/**
 * 「保存前发现」：真实登录 + LIST/STATUS，不 SELECT、不拉邮件，完成后立即断开。
 * 返回的文件夹清单供添加账户向导第二步勾选；同时按连接参数缓存 10 分钟，
 * 保存账户时用来预置 folder 行（避免首次同步前侧栏空白，也避免再把用户的选择丢掉）。
 */
const CACHE_TTL = 10 * 60_000

interface CachedDiscovery {
  at: number
  folders: DiscoveredFolder[]
}

const cache = new Map<string, CachedDiscovery>()

const cacheKey = (input: AccountInput): string =>
  [input.email, input.imapHost, input.imapPort, input.security, input.username || input.email].join("\n")

const isNoSelect = (flags?: Set<string> | string[]): boolean =>
  [...(flags ?? [])].some((flag) => flag.toLowerCase() === "\\noselect")

export async function discoverImap(input: AccountInput): Promise<DiscoveryResult> {
  const client = new ImapFlow(
    buildImapOptions(
      {
        host: input.imapHost,
        port: input.imapPort,
        security: input.security,
        username: input.username || input.email
      },
      input.password,
      { connectionTimeout: 12_000, greetingTimeout: 12_000, socketTimeout: 30_000 }
    )
  )
  try {
    await client.connect()
    const listed = await client.list({ statusQuery: { messages: true, unseen: true } })
    const folders: DiscoveredFolder[] = listed.map((item) => ({
      path: item.path,
      name: item.name || item.path,
      role: folderRoleOf(item.specialUse),
      specialUse: item.specialUse,
      delimiter: item.delimiter || null,
      messages: item.status?.messages ?? 0,
      unseen: item.status?.unseen ?? 0,
      selectable: !isNoSelect(item.flags as Set<string> | undefined)
    }))
    const totalMessages = folders.reduce((sum, folder) => sum + (folder.selectable ? folder.messages : 0), 0)
    cache.set(cacheKey(input), { at: Date.now(), folders })
    return { ok: true, folders, totalMessages }
  } catch (error) {
    // 错误映射与「测试连接」共用一套文案，避免同一个认证失败出现两种说法
    return { ok: false, ...mapImapError(error, input.security) }
  } finally {
    try {
      await client.logout()
    } catch {
      // connect 失败时 imapflow 可能已经关闭连接，这里只是兜底
    }
  }
}

/** 保存账户时取回发现结果；过期或参数变了就当没发现过（走原有默认逻辑）。 */
export function takeDiscovery(input: AccountInput): DiscoveredFolder[] | null {
  const key = cacheKey(input)
  const hit = cache.get(key)
  if (!hit) return null
  cache.delete(key)
  if (Date.now() - hit.at > CACHE_TTL) {
    logger.warn("[account] discovery cache expired", input.email)
    return null
  }
  return hit.folders
}
