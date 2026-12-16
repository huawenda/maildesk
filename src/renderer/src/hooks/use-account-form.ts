import { useEffect, useRef, useState } from "react"
import type { Account, DiscoveredFolder, Security } from "@shared/types"
import { ipcErrorMessage, mail } from "@/lib/ipc"
import { folderRoleLabel } from "@/lib/live"

export type TestState =
  | { kind: "idle" }
  | { kind: "testing" }
  | { kind: "ok"; message: string }
  | { kind: "fail"; message: string }

export interface AccountFormOptions {
  open: boolean
  editingId: string | null
  accounts: Account[]
  onChanged: (accounts: Account[], createdId?: string) => void
  onOpenChange: (open: boolean) => void
}

export const folderLabel = (folder: DiscoveredFolder): string =>
  folderRoleLabel(folder.role) ?? (folder.name || folder.path)

const ROLE_ORDER = ["inbox", "drafts", "sent", "archive", "junk", "trash"]

/**
 * 账户表单编排：字段/测试/保存/文件夹发现/同步范围与三步向导状态。
 * 视图（AccountDialog + AccountSteps）只负责渲染与事件转发。
 */
export function useAccountForm({ open, editingId, accounts, onChanged, onOpenChange }: AccountFormOptions) {
  const [email, setEmailState] = useState("")
  const [displayName, setDisplayName] = useState("")
  const [password, setPasswordState] = useState("")
  const [showPassword, setShowPassword] = useState(false)
  // 打开时的初始值：与它不一致就算「有未保存改动」，此时点遮罩不关闭
  const initialRef = useRef<{
    email: string
    displayName: string
    host: string
    port: string
    security: Security
    username: string
  } | null>(null)
  const [host, setHostState] = useState("")
  const [port, setPortState] = useState("993")
  const [security, setSecurityState] = useState<Security>("tls")
  const [username, setUsernameState] = useState("")
  const [test, setTest] = useState<TestState>({ kind: "idle" })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // 新增向导：1 凭据 → 2 文件夹 → 3 范围
  const [step, setStep] = useState<1 | 2 | 3>(1)
  const [discovering, setDiscovering] = useState(false)
  const [discovered, setDiscovered] = useState<DiscoveredFolder[] | null>(null)
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set())
  const [showCustom, setShowCustom] = useState(false)
  const [syncDays, setSyncDays] = useState<number | null>(null)

  useEffect(() => {
    if (!open) return
    const account = editingId ? accounts.find((item) => item.id === editingId) ?? null : null
    setEmailState(account?.email ?? "")
    setDisplayName(account?.displayName ?? "")
    setPasswordState("")
    setShowPassword(false)
    setHostState(account?.imapHost ?? "")
    setPortState(String(account?.imapPort ?? 993))
    setSecurityState(account?.security ?? "tls")
    setUsernameState(account?.username ?? "")
    setTest({ kind: "idle" })
    setError(null)
    setStep(1)
    setDiscovering(false)
    setDiscovered(null)
    setSelectedPaths(new Set())
    setShowCustom(false)
    setSyncDays(account?.syncDays ?? null)
    initialRef.current = {
      email: account?.email ?? "",
      displayName: account?.displayName ?? "",
      host: account?.imapHost ?? "",
      port: String(account?.imapPort ?? 993),
      security: account?.security ?? "tls",
      username: account?.username ?? ""
    }
  }, [open, editingId, accounts])

  const initial = initialRef.current
  const dirty =
    password !== "" ||
    (initial !== null &&
      (email !== initial.email ||
        displayName !== initial.displayName ||
        host !== initial.host ||
        port !== initial.port ||
        security !== initial.security ||
        username !== initial.username))

  const buildInput = () => ({
    email: email.trim(),
    displayName: displayName.trim() || undefined,
    imapHost: host.trim(),
    imapPort: Number(port) || 993,
    security,
    username: username.trim() || email.trim(),
    password
  })

  /** 连接参数一变，之前的测试与发现就作废：不能把旧服务器的文件夹保存到新账户上。 */
  const resetProbe = () => {
    setTest({ kind: "idle" })
    setDiscovered(null)
    setSelectedPaths(new Set())
  }

  const applyDiscovery = (folders: DiscoveredFolder[]) => {
    setDiscovered(folders)
    setSelectedPaths(
      new Set(folders.filter((folder) => folder.selectable && folder.role !== null).map((folder) => folder.path))
    )
  }

  /** 测试连接 + 保存前发现：一次登录，测试通过后顺带 LIST/STATUS。 */
  const connectAndDiscover = async (): Promise<boolean> => {
    setTest({ kind: "testing" })
    setError(null)
    try {
      const result = await mail.accounts.test(buildInput())
      if (!result.ok) {
        setTest({ kind: "fail", message: result.message })
        return false
      }
      setTest({ kind: "ok", message: result.message ?? "登录成功" })
      setDiscovering(true)
      const discovery = await mail.accounts.discover(buildInput())
      if (!discovery.ok) {
        setTest({ kind: "fail", message: discovery.message })
        return false
      }
      applyDiscovery(discovery.folders)
      return true
    } catch (cause) {
      setTest({ kind: "fail", message: ipcErrorMessage(cause) })
      return false
    } finally {
      setDiscovering(false)
    }
  }

  const goNext = async () => {
    if (step === 1) {
      if (!discovered && !(await connectAndDiscover())) return
      setStep(2)
      return
    }
    if (step === 2) setStep(3)
  }

  const save = async () => {
    setSaving(true)
    setError(null)
    try {
      if (editingId) {
        // 编辑：密码留空表示不改；其余字段整体覆盖
        const input = buildInput()
        const patch = password ? { ...input, syncDays } : { ...input, password: undefined, syncDays }
        const account = await mail.accounts.update(editingId, patch)
        onChanged(accounts.map((item) => (item.id === account.id ? account : item)))
      } else {
        const account = await mail.accounts.create({
          ...buildInput(),
          syncDays,
          enabledPaths: discovered ? Array.from(selectedPaths) : undefined
        })
        onChanged([...accounts, account], account.id)
      }
      onOpenChange(false)
    } catch (cause) {
      setError(ipcErrorMessage(cause))
    } finally {
      setSaving(false)
    }
  }

  const systemFolders = (discovered ?? [])
    .filter((folder) => folder.selectable && folder.role !== null)
    .sort((a, b) => ROLE_ORDER.indexOf(a.role as string) - ROLE_ORDER.indexOf(b.role as string))
  const customFolders = (discovered ?? [])
    .filter((folder) => folder.selectable && folder.role === null)
    .sort((a, b) => a.path.localeCompare(b.path, "zh-Hans-CN"))
  const selectableCount = systemFolders.length + customFolders.length
  const selectedMessages = (discovered ?? []).reduce(
    (sum, folder) => (selectedPaths.has(folder.path) ? sum + folder.messages : sum),
    0
  )
  const wizard = !editingId

  const toggleFolder = (path: string) => {
    setSelectedPaths((current) => {
      const next = new Set(current)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  // 连接参数变化时才作废旧测试；邮箱联动用户名只在编辑态生效
  const setEmail = (next: string) => {
    if (editingId) {
      setUsernameState((current) =>
        current.trim() === "" || current.trim() === email.trim() ? next : current
      )
    }
    setEmailState(next)
    resetProbe()
  }
  const setUsername = (next: string) => {
    setUsernameState(next)
    resetProbe()
  }
  const setPassword = (next: string) => {
    setPasswordState(next)
    resetProbe()
  }
  const setHost = (next: string) => {
    setHostState(next)
    resetProbe()
  }
  const setPort = (next: string) => {
    setPortState(next.replace(/\D/g, "").slice(0, 5))
    resetProbe()
  }
  const setSecurity = (next: Security) => {
    setSecurityState(next)
    resetProbe()
  }

  return {
    editingId,
    email,
    displayName,
    password,
    showPassword,
    host,
    port,
    security,
    username,
    test,
    saving,
    error,
    step,
    setStep,
    discovering,
    discovered,
    selectedPaths,
    showCustom,
    setShowCustom,
    syncDays,
    setSyncDays,
    dirty,
    wizard,
    systemFolders,
    customFolders,
    selectableCount,
    selectedMessages,
    setDisplayName,
    setShowPassword,
    setEmail,
    setUsername,
    setPassword,
    setHost,
    setPort,
    setSecurity,
    toggleFolder,
    connectAndDiscover,
    goNext,
    save
  }
}

export type AccountForm = ReturnType<typeof useAccountForm>
