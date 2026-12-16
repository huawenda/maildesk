import { CaretRight, Check, Eye, EyeSlash } from "@phosphor-icons/react"
import type { DiscoveredFolder, Security } from "@shared/types"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"
import { Tip } from "@/components/ui/tooltip"
import type { AccountForm } from "@/hooks/use-account-form"
import { folderLabel } from "@/hooks/use-account-form"
import { cn } from "@/lib/utils"

const SECURITY_OPTIONS: { value: Security; label: string }[] = [
  { value: "tls", label: "TLS（993）" },
  { value: "starttls", label: "STARTTLS（143）" },
  { value: "tls-insecure", label: "TLS · 忽略证书（993）" },
  { value: "starttls-insecure", label: "STARTTLS · 忽略证书（143）" },
  { value: "none", label: "不加密" }
]

/** 首次同步范围：只限制历史回溯，不影响收件箱首屏。 */
const SCOPE_OPTIONS: { label: string; days: number | null }[] = [
  { label: "全部邮件", days: null },
  { label: "最近 365 天", days: 365 },
  { label: "最近 90 天", days: 90 },
  { label: "最近 30 天", days: 30 }
]

const FIELD_LABEL = "text-mac-caption font-normal text-mac-label-secondary"

/** 第一步：凭据 + 测试连接 / 读取文件夹。 */
export function AccountCredentialsStep({ form }: { form: AccountForm }) {
  const {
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
    error,
    discovering,
    discovered,
    selectableCount,
    setDisplayName,
    setShowPassword,
    setEmail,
    setUsername,
    setPassword,
    setHost,
    setPort,
    setSecurity,
    connectAndDiscover
  } = form

  return (
    <FieldGroup className="gap-3">
      <div className="grid grid-cols-2 gap-3">
        <Field>
          <FieldLabel htmlFor="account-email" className={FIELD_LABEL}>邮箱地址</FieldLabel>
          <Input
            id="account-email"
            value={email}
            aria-label="邮箱地址"
            onChange={(event) => setEmail(event.target.value)}
            placeholder="you@example.com"
            autoComplete="off"
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="account-display-name" className={FIELD_LABEL}>显示名（可选）</FieldLabel>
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
          <FieldLabel htmlFor="account-username" className={FIELD_LABEL}>用户名（默认同邮箱）</FieldLabel>
          <Input
            id="account-username"
            value={username}
            aria-label="用户名"
            onChange={(event) => setUsername(event.target.value)}
            placeholder={email || "用户名"}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="account-password" className={FIELD_LABEL}>密码 / 授权码</FieldLabel>
          <div className="relative">
            <Input
              id="account-password"
              type={showPassword ? "text" : "password"}
              value={password}
              aria-label="密码或授权码"
              onChange={(event) => setPassword(event.target.value)}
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
          <FieldLabel htmlFor="account-host" className={FIELD_LABEL}>IMAP 主机</FieldLabel>
          <Input
            id="account-host"
            value={host}
            aria-label="IMAP 主机"
            onChange={(event) => setHost(event.target.value)}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="account-port" className={FIELD_LABEL}>端口</FieldLabel>
          <Input
            id="account-port"
            value={port}
            aria-label="端口"
            onChange={(event) => setPort(event.target.value)}
            inputMode="numeric"
            className="tabular-nums"
          />
        </Field>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <Field>
          <FieldLabel htmlFor="account-security" className={FIELD_LABEL}>加密方式</FieldLabel>
          <Select
            value={security}
            items={SECURITY_OPTIONS}
            onValueChange={(value) => setSecurity(value as Security)}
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
          {test.kind === "testing" || discovering ? <Spinner className="size-3.5" /> : null}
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
          <AlertDescription className="text-mac-caption leading-relaxed">{test.message}</AlertDescription>
        </Alert>
      ) : null}

      {error ? (
        <Alert variant="destructive" className="px-3 py-2">
          <AlertDescription className="text-mac-caption">{error}</AlertDescription>
        </Alert>
      ) : null}
    </FieldGroup>
  )
}

function FolderRow({ folder, form }: { folder: DiscoveredFolder; form: AccountForm }) {
  const checked = form.selectedPaths.has(folder.path)
  return (
    <label className="flex w-full cursor-default items-center gap-2.5 rounded-mac-control px-2 py-1.5 text-left transition-colors hover:bg-mac-fill-quinary">
      <Checkbox
        checked={checked}
        onCheckedChange={() => form.toggleFolder(folder.path)}
        aria-label={folderLabel(folder)}
      />
      <span className="min-w-0 flex-1 truncate text-mac-body">{folderLabel(folder)}</span>
      <span className="shrink-0 tabular-nums text-mac-caption text-mac-label-secondary">{folder.messages} 封</span>
    </label>
  )
}

/** 第二步：服务器文件夹勾选。 */
export function AccountFoldersStep({ form }: { form: AccountForm }) {
  const { systemFolders, customFolders, selectableCount, showCustom, setShowCustom } = form
  return (
    <div className="flex flex-col gap-2">
      <div className="-mx-2 flex flex-col">
        {systemFolders.map((folder) => (
          <FolderRow key={folder.path} folder={folder} form={form} />
        ))}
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
            {showCustom
              ? customFolders.map((folder) => <FolderRow key={folder.path} folder={folder} form={form} />)
              : null}
          </>
        ) : null}
        {selectableCount === 0 ? (
          <div className="px-2 py-4 text-mac-caption text-mac-label-secondary">服务器上没有可同步的文件夹。</div>
        ) : null}
      </div>
    </div>
  )
}

/** 第三步：历史回溯范围。 */
export function AccountScopeStep({ form }: { form: AccountForm }) {
  const {
    syncDays,
    setSyncDays,
    selectedPaths,
    selectedMessages,
    customFolders,
    systemFolders,
    error
  } = form
  return (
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
            其余 {customFolders.length + systemFolders.length - selectedPaths.size} 个文件夹不同步
          </div>
        ) : null}
      </div>

      {error ? (
        <div className="rounded-mac-control bg-mac-red/10 px-3 py-2 text-mac-caption text-mac-red">{error}</div>
      ) : null}
    </div>
  )
}
