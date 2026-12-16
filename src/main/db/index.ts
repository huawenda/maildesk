import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { MIGRATIONS, ensureSyncFactsSchema } from "./schema"

let db: DatabaseSync | null = null
type PreparedStatement = ReturnType<DatabaseSync["prepare"]>
/**
 * 预编译语句缓存：同一 SQL（尤其是热点查询/写入）反复 prepare 没必要。
 * 设上限防止动态 `IN (...)` 占位符数量变化导致缓存无限增长；超限时整体清空。
 */
const STATEMENT_CACHE_LIMIT = 256
const statementCache = new Map<string, PreparedStatement>()

function prepared(sql: string): PreparedStatement {
  const cached = statementCache.get(sql)
  if (cached) return cached
  if (statementCache.size >= STATEMENT_CACHE_LIMIT) statementCache.clear()
  const statement = getDb().prepare(sql)
  statementCache.set(sql, statement)
  return statement
}

export function openDb(dir: string): DatabaseSync {
  mkdirSync(dir, { recursive: true })
  const instance = new DatabaseSync(join(dir, "maildesk.db"))
  instance.exec("PRAGMA journal_mode = WAL")
  instance.exec("PRAGMA foreign_keys = ON")
  instance.exec("PRAGMA busy_timeout = 5000")
  migrate(instance)
  // 共库（Electron/Tauri）时 user_version 可能领先于本分支的迁移数，循环会跳过 v18；
  // 按列/表存在性补一次，幂等，不推进 user_version。
  ensureSyncFactsSchema(instance)
  statementCache.clear()
  db = instance
  return instance
}

export function getDb(): DatabaseSync {
  if (!db) throw new Error("db-not-initialized")
  return db
}

export function closeDb(): void {
  statementCache.clear()
  db?.close()
  db = null
}

function migrate(instance: DatabaseSync): void {
  const row = instance.prepare("PRAGMA user_version").get() as { user_version?: number } | undefined
  let version = Number(row?.user_version ?? 0)
  if (version > MIGRATIONS.length) {
    // Electron/Tauri 曾共库：Tauri 把版本推到 19，本分支只有 18 条。两边现已隔离，
    // 把版本对齐到本分支最新，否则以后每次新增迁移都会被 while 循环跳过。
    // Tauri 的 v18/v19 结构（FTS 触发器 / trigram）留在库里，不影响 Electron 使用。
    console.warn(
      `[db] schema ahead of this build: user_version=${version}, migrations=${MIGRATIONS.length}; 对齐到本分支版本`
    )
    instance.exec(`PRAGMA user_version = ${MIGRATIONS.length}`)
    version = MIGRATIONS.length
  }
  while (version < MIGRATIONS.length) {
    instance.exec("BEGIN")
    try {
      instance.exec(MIGRATIONS[version])
      version += 1
      instance.exec(`PRAGMA user_version = ${version}`)
      instance.exec("COMMIT")
    } catch (error) {
      instance.exec("ROLLBACK")
      throw error
    }
  }
}

/** node:sqlite 的返回值都是 unknown，这里统一收口，避免每个调用点重复断言。 */
export function all<T>(sql: string, ...params: (string | number | null | Uint8Array)[]): T[] {
  return prepared(sql).all(...params) as T[]
}

export function get<T>(sql: string, ...params: (string | number | null | Uint8Array)[]): T | undefined {
  return prepared(sql).get(...params) as T | undefined
}

export function run(sql: string, ...params: (string | number | null | Uint8Array)[]): void {
  prepared(sql).run(...params)
}

/**
 * 把一个多语句写入包进事务：中途抛错整批回滚，避免「正文写进去了、附件元数据没写全」
 * 这类半截状态；批量插入时也省掉逐条提交的开销。
 * 不支持嵌套（SQLite 默认不允许嵌套 BEGIN），只能在最外层调用。
 */
export function transaction<T>(fn: () => T): T {
  const instance = getDb()
  instance.exec("BEGIN")
  try {
    const result = fn()
    instance.exec("COMMIT")
    return result
  } catch (error) {
    instance.exec("ROLLBACK")
    throw error
  }
}
