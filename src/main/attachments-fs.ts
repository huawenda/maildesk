/**
 * 附件落盘侧的纯文件系统辅助（不依赖 Electron / 数据库），可直接进 vitest。
 */
import { access, mkdir, rename, rm, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"

/** 文件名里不能出现路径分隔符与 Windows 保留字符，否则写盘会失败；空名退回「附件」。 */
export function safeFilename(name: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").trim()
  return cleaned.length > 0 ? cleaned.slice(0, 180) : "附件"
}

export async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

/** 同目录重名时追加 (1)(2)…，不覆盖用户已有文件。 */
export async function uniquePath(dir: string, name: string): Promise<string> {
  const dot = name.lastIndexOf(".")
  const stem = dot > 0 ? name.slice(0, dot) : name
  const ext = dot > 0 ? name.slice(dot) : ""
  let candidate = join(dir, name)
  let index = 1
  while (await fileExists(candidate)) {
    candidate = join(dir, `${stem} (${index})${ext}`)
    index += 1
  }
  return candidate
}

/**
 * 原子写入 0 字节文件（先写 `.part` 再改名）：0 字节附件不走服务器 part 下载时直接落缓存，
 * 与 streamToFile 保持同一份完整性约定（缓存里不会出现未改名的半截文件）。
 */
export async function writeEmptyFile(target: string): Promise<void> {
  await mkdir(dirname(target), { recursive: true })
  const partial = `${target}.part`
  try {
    await writeFile(partial, "")
    await rename(partial, target)
  } catch (error) {
    await rm(partial, { force: true }).catch(() => undefined)
    throw error
  }
}
