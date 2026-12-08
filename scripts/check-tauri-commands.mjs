// 校验 Tauri 侧的通道镜像与 TS 侧唯一来源一致（迁移期人工兜底，check:docs 不扫描 docs/tauri）。
// 1. src/shared/channels.ts 里的通道名 必须与 src-tauri/src/ipc.rs 的 CHANNELS 完全相同；
// 2. EVENT_CHANNELS 必须是 CHANNELS 的子集；
// 3. src-tauri/src/injected.js 必须对每个通道都有 request()/listen() 调用。
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, resolve } from "node:path"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const read = (p) => readFileSync(resolve(root, p), "utf8")

const tsSource = read("src/shared/channels.ts")
const rustSource = read("src-tauri/src/ipc.rs")
const injectedSource = read("src-tauri/src/injected.js")

const CHANNEL_RE = /"([a-z][a-z-]*:[a-z-]+)"/g

const tsChannels = [...tsSource.matchAll(CHANNEL_RE)].map((m) => m[1])

function readArray(name) {
  const block = rustSource.match(
    new RegExp(`pub const ${name}: &\\[&str\\] = &\\[([\\s\\S]*?)\\];`)
  )
  if (!block) throw new Error(`ipc.rs 里找不到 ${name} 数组`)
  return [...block[1].matchAll(CHANNEL_RE)].map((m) => m[1])
}

const rustChannels = readArray("CHANNELS")
const rustEvents = readArray("EVENT_CHANNELS")
const injectedChannels = [...injectedSource.matchAll(CHANNEL_RE)].map((m) => m[1])

const problems = []
const unique = (list) => new Set(list)

const tsSet = unique(tsChannels)
const rustSet = unique(rustChannels)
const eventSet = unique(rustEvents)
const injectedSet = unique(injectedChannels)

if (tsSet.size !== tsChannels.length) {
  problems.push(`channels.ts 有重复通道名（${tsChannels.length} 条 / ${tsSet.size} 个唯一值）`)
}

for (const name of tsSet) {
  if (!rustSet.has(name)) problems.push(`ipc.rs CHANNELS 缺少 ${name}`)
  if (!injectedSet.has(name)) problems.push(`injected.js 未实现 ${name}`)
}
for (const name of rustSet) {
  if (!tsSet.has(name)) problems.push(`ipc.rs CHANNELS 多出 ${name}（channels.ts 没有）`)
}
for (const name of eventSet) {
  if (!tsSet.has(name)) problems.push(`EVENT_CHANNELS 里的 ${name} 不在 channels.ts`)
  if (!rustSet.has(name)) problems.push(`EVENT_CHANNELS 里的 ${name} 不在 CHANNELS`)
}
for (const name of injectedSet) {
  if (!tsSet.has(name)) problems.push(`injected.js 多出通道 ${name}`)
}

if (problems.length > 0) {
  console.error("通道表不一致：")
  for (const problem of problems) console.error(`  - ${problem}`)
  process.exit(1)
}

console.log(
  `通道表一致：TS ${tsSet.size} / Rust ${rustSet.size} / 事件 ${eventSet.size} / 注入 ${injectedSet.size}`
)
