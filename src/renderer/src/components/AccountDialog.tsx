import { useEffect, useRef, useState } from "react"
import { CaretRight, Check, CircleNotch, Eye, EyeSlash } from "@phosphor-icons/react"
import type { Account, DiscoveredFolder, Security } from "@shared/types"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Kbd } from "@/components/ui/kbd"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Tip } from "@/components/ui/tooltip"
import { ipcErrorMessage, mail } from "@/lib/ipc"
import { folderRoleLabel } from "@/lib/live"
import { cn } from "@/lib/utils"

const SECURITY_OPTIONS: { value: Security; label: string }[] = [
  { value: "tls", label: "TLS（993）" },
  { value: "starttls", label: "STARTTLS（143）" },
  { value: "tls-insecure", label: "TLS · 忽略证书（993）" },
  { value: "starttls-insecure", label: "STARTTLS · 忽略证书（143）" },
  { value: "none", label: "不加密" }
]

const ROLE_ORDER = ["inbox", "drafts", "sent", "archive", "junk", "trash"]

/** 首次同步范围：只限制历史回溯，不影响收件箱首屏。 */
const SCOPE_OPTIONS: { label: string; days: number | null }[] = [
  { label: "全部邮件", days: null },
  { label: "最近 365 天", days: 365 },
  { label: "最近 90 天", days: 90 },
  { label: "最近 30 天", days: 30 }
]

type TestState =
  | { kind: "idle" }
  | { kind: "testing" }
  | { kind: "ok"; message: string }
  | { kind: "fail"; message: string }

interface AccountDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  accounts: Account[]
  /** null 表示新增；否则编辑该账户 */
  editingId: string | null
  /** 账户列表变化；新增时第二个参数带回新账户 id，调用方据此切换过去 */
  onChanged: (accounts: Account[], createdId?: string) => void
  /** 首次没有账户时的强制添加：遮罩变暗、不可关闭（Esc / 点外面 / 取消都不行），只能保存 */
  required?: boolean
}

const folderLabel = (folder: DiscoveredFolder): string =>
  folderRoleLabel(folder.role) ?? (folder.name || folder.path)

/**
 * 账户表单：新增走三步向导（凭据 → 文件夹 → 同步范围），编辑仍是单页表单。
 * 第二步的数据来自保存前的真实发现（`accounts:discover`），不是猜的；
 * 保存时把勾选与范围一起交给主进程，文件夹清单直接从发现缓存落库。
 */
export function AccountDialog({ open, onOpenChange, accounts, editingId, onChanged, required = false }: AccountDialogProps) {
  const bodyRef = useRef<HTMLDivElement>(null)
  const [email, setEmail] = useState("")
  const [displayName, setDisplayName] = useState("")
  const [password, setPassword] = useState("")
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
  const [host, setHost] = useState("")
  const [port, setPort] = useState("993")
  const [security, setSecurity] = useState<Security>("tls")
  const [username, setUsername] = useState("")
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
    setEmail(account?.email ?? "")
    setDisplayName(account?.displayName ?? "")
    setPassword("")
    setShowPassword(false)
    setHost(account?.imapHost ?? "")
    setPort(String(account?.imapPort ?? 993))
    setSecurity(account?.security ?? "tls")
    setUsername(account?.username ?? "")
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

  const folderRow = (folder: DiscoveredFolder) => {
    const checked = selectedPaths.has(folder.path)
    return (
      <label
        key={folder.path}
        className="flex w-full cursor-default items-center gap-2.5 rounded-mac-control px-2 py-1.5 text-left transition-colors hover:bg-mac-fill-quinary"
      >
        <Checkbox
          checked={checked}
          onCheckedChange={() => toggleFolder(folder.path)}
          aria-label={folderLabel(folder)}
        />
        <span className="min-w-0 flex-1 truncate text-mac-body">{folderLabel(folder)}</span>
        <span className="shrink-0 tabular-nums text-mac-caption text-mac-label-secondary">{folder.messages} 封</span>
      </label>
    )
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // 强制流程里唯一出口是「保存成功」，其它关闭请求全部忽略
        if (required && !next) return
        onOpenChange(next)
      }}
    >
      <DialogContent
        aria-describedby={undefined}
        dimmed={required}
        blockOutsideClose={required || dirty || (wizard && step > 1)}
        onEscapeKeyDown={(event) => {
          if (required) event.preventDefault()
        }}
      >
        <div className="flex h-12 shrink-0 items-center gap-2 border-b border-table-line px-4">
          <DialogTitle>{editingId ? "编辑账户" : "添加账户"}</DialogTitle>
          {wizard ? (
            <span className="ml-auto tabular-nums text-mac-caption text-mac-label-secondary" aria-live="polite">
              {step} / 3
            </span>
          ) : (
            <Kbd className="ml-auto">Esc</Kbd>
          )}
        </div>

        <ScrollArea className="min-h-0 flex-1" viewportRef={bodyRef} viewportClassName="p-4">
          {step === 1 ? (
            <FieldGroup className="gap-3">
              <div className="grid grid-cols-2 gap-3">
                <Field>
                  <FieldLabel htmlFor="account-email" className="text-mac-caption font-normal text-mac-label-secondary">邮箱地址</FieldLabel>
                  <Input
                    id="account-email"
                    value={email}
                    aria-label="邮箱地址"
                    onChange={(event) => {
                      const next = event.target.value
                      // 编辑时用户名若还是旧邮箱（或空，等于默认用邮箱），跟着一起改；
                      // 用户手填过 DOMAIN\user 这类账号名则原样保留
                      if (editingId) {
                        setUsername((current) =>
                          current.trim() === "" || current.trim() === email.trim() ? next : current
                        )
                      }
                      setEmail(next)
                      resetProbe()
                    }}
                    placeholder="you@example.com"
                    autoComplete="off"
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="account-display-name" className="text-mac-caption font-normal text-mac-label-secondary">显示名（可选）</FieldLabel>
                  <Input
                    id="account-display-name"
                    value={displayName}
                    aria-label="显示名"
                    onChange={(event) => setDisplayName(event.target.value)}
                    placeholder="Personal"
                  />
                </Field>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <Field>
                  <FieldLabel htmlFor="account-username" className="text-mac-caption font-normal text-mac-label-secondary">用户名（默认同邮箱）</FieldLabel>
                  <Input
                    id="account-username"
                    value={username}
                    aria-label="用户名"
                    onChange={(event) => {
                      setUsername(event.target.value)
                      resetProbe()
                    }}
                    placeholder={email || "用户名"}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="account-password" className="text-mac-caption font-normal text-mac-label-secondary">密码 / 授权码</FieldLabel>
                  <div className="relative">
                    <Input
                      id="account-password"
                      type={showPassword ? "text" : "password"}
                      value={password}
                      aria-label="密码或授权码"
                      onChange={(event) => {
                        setPassword(event.target.value)
                        resetProbe()
                      }}
                      placeholder={editingId ? "留空则不修改密码" : "使用 DPAPI 加密后单独存储"}
                      autoComplete="new-password"
                      className="pr-9"
                    />
                    <Tip label={showPassword ? "隐藏密码" : "显示密码"}>
                      <button
                        type="button"
                        aria-label={showPassword ? "隐藏密码" : "显示密码"}
                        onClick={() => setShowPassword((value) => !value)}
                        className="absolute right-1 top-1/2 flex size-7 -translate-y-1/2 items-center justify-center rounded-mac-control text-mac-label-secondary transition-colors hover:bg-mac-fill-secondary hover:text-mac-label"
                      >
                        {showPassword ? <EyeSlash className="size-4" /> : <Eye className="size-4" />}
                      </button>
                    </Tip>
                  </div>
                </Field>
              </div>

              <div className="grid grid-cols-[1fr_105px] gap-3">
                <Field>
                  <FieldLabel htmlFor="account-host" className="text-mac-caption font-normal text-mac-label-secondary">IMAP 主机</FieldLabel>
                  <Input
                    id="account-host"
                    value={host}
                    aria-label="IMAP 主机"
                    onChange={(event) => {
                      setHost(event.target.value)
                      resetProbe()
                    }}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="account-port" className="text-mac-caption font-normal text-mac-label-secondary">端口</FieldLabel>
                  <Input
                    id="account-port"
                    value={port}
                    aria-label="端口"
                    onChange={(event) => {
                      setPort(event.target.value.replace(/\D/g, "").slice(0, 5))
                      resetProbe()
                    }}
                    inputMode="numeric"
                    className="tabular-nums"
                  />
                </Field>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <Field>
                  <FieldLabel htmlFor="account-security" className="text-mac-caption font-normal text-mac-label-secondary">加密方式</FieldLabel>
                  <Select
                    value={security}
                    items={SECURITY_OPTIONS}
                    onValueChange={(value) => {
                      setSecurity(value as Security)
                      resetProbe()
                    }}
                  >
                    <SelectTrigger id="account-security" aria-label="加密方式">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {SECURITY_OPTIONS.map((option) => (
                        <SelectItem key={option.value} value={option.value}>
                          {option.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void connectAndDiscover()}
                  disabled={test.kind === "testing" || discovering || !host || !port || !email || !password}
                >
                  {test.kind === "testing" || discovering ? (
                    <CircleNotch className="size-3.5 animate-spin" />
                  ) : null}
                  测试连接
                </Button>
                {discovering ? (
                  <span className="text-mac-caption text-mac-label-secondary">正在读取文件夹…</span>
                ) : discovered ? (
                  <span className="flex items-center gap-1 text-mac-caption text-mac-green">
                    <Check className="size-3.5" /> 可见 {selectableCount} 个文件夹 · 共{" "}
                    {discovered.reduce((sum, folder) => sum + (folder.selectable ? folder.messages : 0), 0)} 封
                  </span>
                ) : test.kind === "ok" ? (
                  <span className="flex items-center gap-1 text-mac-caption text-mac-green">
                    <Check className="size-3.5" /> {test.message}
                  </span>
                ) : null}
              </div>

              {test.kind === "fail" ? (
                <Alert variant="destructive" className="px-3 py-2">
                  <AlertDescription className="text-mac-caption leading-relaxed">
                    {test.message}
                  </AlertDescription>
                </Alert>
              ) : null}

              {error ? (
                <Alert variant="destructive" className="px-3 py-2">
                  <AlertDescription className="text-mac-caption">{error}</AlertDescription>
                </Alert>
              ) : null}
            </FieldGroup>
          ) : null}

          {step === 2 ? (
            <div className="flex flex-col gap-2">
              <div className="-mx-2 flex flex-col">
                {systemFolders.map(folderRow)}
                {customFolders.length > 0 ? (
                  <>
                    <button
                      type="button"
                      onClick={() => setShowCustom((value) => !value)}
                      className="mt-1 flex items-center gap-1.5 rounded-mac-control px-2 py-1.5 text-left text-mac-caption text-mac-label-secondary transition-colors hover:bg-mac-fill-quinary"
                      aria-expanded={showCustom}
                    >
                      <CaretRight className={cn("size-3 transition-transform", showCustom && "rotate-90")} />
                      其他文件夹（{customFolders.length} 个）
                    </button>
                    {showCustom ? customFolders.map(folderRow) : null}
                  </>
                ) : null}
                {selectableCount === 0 ? (
                  <div className="px-2 py-4 text-mac-caption text-mac-label-secondary">服务器上没有可同步的文件夹。</div>
                ) : null}
              </div>
            </div>
          ) : null}

          {step === 3 ? (
            <div className="flex flex-col gap-4">
              <div>
                <div className="mb-1.5 text-mac-caption text-mac-label-secondary">同步范围</div>
                <div className="grid grid-cols-2 gap-2">
                  {SCOPE_OPTIONS.map((option) => {
                    const active = syncDays === option.days
                    return (
                      <button
                        key={option.label}
                        type="button"
                        onClick={() => setSyncDays(option.days)}
                        aria-pressed={active}
                        className={cn(
                          "rounded-mac-control border px-3 py-2 text-left text-mac-body transition-colors",
                          active
                            ? "border-mac-accent bg-mac-accent/10 text-mac-label"
                            : "border-mac-border text-mac-label-secondary hover:bg-mac-fill-quinary"
                        )}
                      >
                        {option.label}
                        {option.days === null ? (
                          <span className="ml-1 text-mac-caption text-mac-label-secondary">推荐</span>
                        ) : null}
                      </button>
                    )
                  })}
                </div>
              </div>

              <div className="rounded-mac-control bg-mac-fill-quinary px-3 py-2.5 text-mac-caption leading-relaxed text-mac-label-secondary">
                <div>
                  计划：{selectedPaths.size} 个文件夹 · 首屏约 {selectedMessages} 封
                </div>
                {customFolders.length + systemFolders.length > selectedPaths.size ? (
                  <div className="mt-1">
                    其余{" "}
                    {customFolders.length + systemFolders.length - selectedPaths.size}{" "}
                    个文件夹不同步
                  </div>
                ) : null}
              </div>

              {error ? (
                <div className="rounded-mac-control bg-mac-red/10 px-3 py-2 text-mac-caption text-mac-red">{error}</div>
              ) : null}
            </div>
          ) : null}
        </ScrollArea>

        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-table-line bg-mac-fill-tertiary px-4 py-3">
          {required ? null : (
            <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
              取消
            </Button>
          )}
          {wizard && step > 1 ? (
            <Button type="button" variant="secondary" onClick={() => setStep(step === 3 ? 2 : 1)} disabled={saving}>
              上一步
            </Button>
          ) : null}
          {wizard && step < 3 ? (
            <Button
              type="button"
              onClick={() => void goNext()}
              disabled={
                step === 1 ? test.kind === "testing" || discovering || !email || !host || !password : false
              }
            >
              {test.kind === "testing" || discovering ? <CircleNotch className="size-3.5 animate-spin" /> : null}
              下一步
            </Button>
          ) : (
            <Button
              type="button"
              onClick={save}
              disabled={saving || !email || !host || (!editingId && !password)}
            >
              {saving ? <CircleNotch className="size-3.5 animate-spin" /> : null}
              {editingId ? "保存修改" : "开始同步"}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
