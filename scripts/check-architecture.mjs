#!/usr/bin/env node
/**
 * 架构依赖方向检查（`npm run check:docs` 会一起跑；也可单独 `npm run check:arch`）。
 *
 * 规则只卡「明确不该出现的跨层依赖」，不追求通用 import 分析器：
 * 1. src/renderer/** 不能直接用 Node 内建模块 / electron，也不能 import main / preload；
 * 2. src/preload/** 不能 import main / renderer；
 * 3. src/main/db/** 不能 import sync / ipc / renderer / preload / electron；
 * 4. src/shared/** 保持纯契约与工具，不能 import main / renderer / preload / electron / Node 内建；
 * 5. src/main/** 不能 import renderer / preload。
 *
 * 另外输出非测试源码中超过 800 行的热点文件（warning，不阻断）。
 */
import { readdirSync, readFileSync } from "node:fs"
import { builtinModules } from "node:module"
import { extname, join, posix, relative } from "node:path"

const ROOT = process.cwd()
const SOURCE_EXT = new Set([".ts", ".tsx", ".js", ".mjs", ".cjs"])
const BUILTINS = new Set(
  builtinModules.flatMap((name) => (name.startsWith("node:") ? [name, name.slice(5)] : [name, `node:${name}`]))
)

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "out" || entry.name === "release") continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (SOURCE_EXT.has(extname(entry.name))) out.push(full)
  }
  return out
}

// 去掉注释，避免注释里的示例 import 误报（块注释 + 行注释）
function stripComments(code) {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:\\])\/\/.*$/gm, "$1")
}

function extractSpecifiers(code) {
  const stripped = stripComments(code)
  const specifiers = new Set()
  const patterns = [
    /\bfrom\s*["']([^"']+)["']/g,
    /\bimport\s*["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g
  ]
  for (const pattern of patterns) {
    for (const match of stripped.matchAll(pattern)) specifiers.add(match[1])
  }
  return [...specifiers]
}

function normalizeTarget(fromRel, specifier) {
  if (specifier.startsWith(".")) {
    return posix.normalize(posix.join(posix.dirname(fromRel), specifier.replaceAll("\\", "/")))
  }
  if (specifier.startsWith("@/")) return `src/renderer/src/${specifier.slice(2)}`
  if (specifier.startsWith("@shared/")) return `src/shared/${specifier.slice(8)}`
  if (specifier.startsWith("@fixtures/")) return `fixtures/${specifier.slice(10)}`
  return null
}

function isBareNodeOrElectron(specifier) {
  if (specifier === "electron" || specifier.startsWith("electron/")) return true
  if (BUILTINS.has(specifier)) return true
  if (specifier.startsWith("node:")) return true
  return false
}

const RULES = [
  {
    label: "renderer 不能直接使用 Node / Electron 或依赖 main / preload",
    applies: (file) => file.startsWith("src/renderer/"),
    check: (_file, spec, target) => {
      if (isBareNodeOrElectron(spec)) return `${spec}（请走 window.mail / preload 契约）`
      if (target && (target.startsWith("src/main/") || target.startsWith("src/preload/"))) {
        return `${spec} → ${target}`
      }
      return null
    }
  },
  {
    label: "preload 不能依赖 main / renderer",
    applies: (file) => file.startsWith("src/preload/"),
    check: (_file, spec, target) => {
      if (target && (target.startsWith("src/main/") || target.startsWith("src/renderer/"))) {
        return `${spec} → ${target}`
      }
      return null
    }
  },
  {
    label: "main/db 不能依赖 sync / ipc / renderer / preload / electron",
    applies: (file) => file.startsWith("src/main/db/"),
    check: (_file, spec, target) => {
      if (spec === "electron" || spec.startsWith("electron/")) return spec
      if (
        target &&
        (target.startsWith("src/main/sync/") ||
          target.startsWith("src/main/ipc/") ||
          target.startsWith("src/renderer/") ||
          target.startsWith("src/preload/"))
      ) {
        return `${spec} → ${target}`
      }
      return null
    }
  },
  {
    label: "shared 保持纯契约 / 工具（不能依赖 main / renderer / preload / electron / Node 内建）",
    applies: (file) => file.startsWith("src/shared/"),
    check: (_file, spec, target) => {
      if (isBareNodeOrElectron(spec)) return spec
      if (
        target &&
        (target.startsWith("src/main/") ||
          target.startsWith("src/renderer/") ||
          target.startsWith("src/preload/"))
      ) {
        return `${spec} → ${target}`
      }
      return null
    }
  },
  {
    label: "main 不能依赖 renderer / preload",
    applies: (file) => file.startsWith("src/main/"),
    check: (_file, spec, target) => {
      if (target && (target.startsWith("src/renderer/") || target.startsWith("src/preload/"))) {
        return `${spec} → ${target}`
      }
      return null
    }
  }
]

const problems = []
let scanned = 0
let edges = 0
const srcDir = join(ROOT, "src")
for (const full of walk(srcDir)) {
  const rel = relative(ROOT, full).replaceAll("\\", "/")
  if (rel.endsWith(".test.ts") || rel.endsWith(".test.tsx")) continue
  scanned += 1
  const code = readFileSync(full, "utf8")
  for (const spec of extractSpecifiers(code)) {
    edges += 1
    const target = normalizeTarget(rel, spec)
    for (const rule of RULES) {
      if (!rule.applies(rel)) continue
      const issue = rule.check(rel, spec, target)
      if (issue) problems.push(`${rel}: ${rule.label} — ${issue}`)
    }
  }
}

// 热点文件提醒：超过 800 行的非测试源码（warning，不再阻断）
const WARN_LINES = 800
const hotspots = []
for (const full of walk(srcDir)) {
  const rel = relative(ROOT, full).replaceAll("\\", "/")
  if (rel.endsWith(".test.ts") || rel.endsWith(".test.tsx")) continue
  const lines = readFileSync(full, "utf8").split(/\r?\n/).length
  if (lines > WARN_LINES) hotspots.push({ rel, lines })
}
hotspots.sort((a, b) => b.lines - a.lines)

if (problems.length > 0) {
  console.error("架构依赖检查未通过：")
  for (const problem of problems) console.error(`  - ${problem}`)
  process.exit(1)
}

console.log(
  `check:arch — 扫描 ${scanned} 个源文件 · ${edges} 条 import · 0 处跨层违规` +
    (hotspots.length > 0 ? ` · ${hotspots.length} 个热点文件（>${WARN_LINES} 行）` : "")
)
for (const hot of hotspots) {
  console.log(`  warning 热点文件 ${hot.lines} 行  ${hot.rel}（新逻辑优先放新文件）`)
}
