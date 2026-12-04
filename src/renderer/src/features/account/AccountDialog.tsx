import { useEffect, useRef, useState } from "react"
import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  DialogTrigger,
  Divider,
  Dropdown,
  Field,
  Input,
  MessageBar,
  MessageBarBody,
  Option,
  SpinButton,
  Spinner,
  Text,
  makeStyles,
  tokens
} from "@fluentui/react-components"
import {
  DismissRegular,
  EyeOffRegular,
  EyeRegular
} from "@fluentui/react-icons"
import { ACCOUNT_DIALOG_WIDTH, ACCOUNT_PORT_WIDTH } from "../../layout"

export interface ExperimentAccount {
  email: string
  displayName: string
  server: string
  port: number
  security: "ssl" | "starttls" | "none"
}

const securityOptions: Array<{ value: ExperimentAccount["security"]; label: string }> = [
  { value: "ssl", label: "SSL / TLS" },
  { value: "starttls", label: "STARTTLS" },
  { value: "none", label: "无加密" }
]

const useStyles = makeStyles({
  surface: {
    width: `${ACCOUNT_DIALOG_WIDTH}px`,
    maxWidth: `calc(100vw - ${tokens.spacingHorizontalXXL} * 2)`
  },
  content: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalM
  },
  sectionTitle: {
    fontWeight: tokens.fontWeightSemibold
  },
  serverRow: {
    display: "grid",
    gridTemplateColumns: `minmax(0, 1fr) ${ACCOUNT_PORT_WIDTH}px`,
    gap: tokens.spacingHorizontalM,
    alignItems: "start"
  },
  passwordRow: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalXS
  },
  passwordInput: {
    flex: 1
  },
  hint: {
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase200
  }
})

export function AccountDialog({
  open,
  account,
  onOpenChange,
  onSave
}: {
  open: boolean
  account: ExperimentAccount
  onOpenChange: (open: boolean) => void
  onSave: (account: ExperimentAccount) => void
}) {
  const styles = useStyles()
  const [email, setEmail] = useState(account.email)
  const [displayName, setDisplayName] = useState(account.displayName)
  const [password, setPassword] = useState("")
  const [server, setServer] = useState(account.server)
  const [port, setPort] = useState(account.port)
  const [security, setSecurity] = useState<ExperimentAccount["security"]>(account.security)
  const [showPassword, setShowPassword] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [testing, setTesting] = useState(false)
  const [result, setResult] = useState<{ intent: "success" | "error"; text: string } | null>(null)
  const timerRef = useRef<number | null>(null)

  useEffect(() => {
    if (!open) return
    setEmail(account.email)
    setDisplayName(account.displayName)
    setPassword("")
    setServer(account.server)
    setPort(account.port)
    setSecurity(account.security)
    setShowPassword(false)
    setSubmitted(false)
    setTesting(false)
    setResult(null)
  }, [open, account])

  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    },
    []
  )

  const emailError = !email.trim()
    ? "请输入邮箱地址"
    : !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())
      ? "邮箱地址格式不正确"
      : undefined
  const passwordError = !password ? "请输入密码或授权码" : undefined
  const serverError = !server.trim() ? "请输入 IMAP 服务器" : undefined
  const portError = !Number.isFinite(port) || port < 1 || port > 65535 ? "端口需在 1–65535 之间" : undefined
  const hasError = Boolean(emailError || passwordError || serverError || portError)

  const validate = () => {
    setSubmitted(true)
    return !hasError
  }

  const testConnection = () => {
    if (!validate()) return
    setTesting(true)
    setResult(null)
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null
      setTesting(false)
      setResult(
        /bad/i.test(server)
          ? {
              intent: "error",
              text: `无法连接 ${server}:${port}，请检查服务器与端口（演示，不会真的登录）。`
            }
          : {
              intent: "success",
              text: `已连接 ${server}:${port}，凭据有效（演示，不会真的登录）。`
            }
      )
    }, 900)
  }

  const save = () => {
    if (!validate()) return
    onSave({
      email: email.trim(),
      displayName: displayName.trim(),
      server: server.trim(),
      port,
      security
    })
    onOpenChange(false)
  }

  const securityLabel = securityOptions.find((option) => option.value === security)?.label ?? ""

  return (
    <Dialog open={open} onOpenChange={(_, data) => onOpenChange(data.open)}>
      <DialogSurface className={styles.surface} aria-label="账户设置">
        <DialogBody>
          <DialogTitle
            action={
              <DialogTrigger action="close">
                <Button appearance="subtle" aria-label="关闭账户设置" icon={<DismissRegular />} />
              </DialogTrigger>
            }
          >
            账户设置
          </DialogTitle>
          <DialogContent className={styles.content}>
            <MessageBar intent="info">
              <MessageBarBody>MailDesk 只通过 IMAP 收信，不需要 SMTP。</MessageBarBody>
            </MessageBar>

            <Field
              label="邮箱地址"
              required
              validationState={submitted && emailError ? "error" : "none"}
              validationMessage={submitted ? emailError : undefined}
            >
              <Input
                type="email"
                value={email}
                autoComplete="username"
                onChange={(_, data) => setEmail(data.value)}
              />
            </Field>

            <Field
              label="密码 / 授权码"
              required
              validationState={submitted && passwordError ? "error" : "none"}
              validationMessage={submitted ? passwordError : undefined}
            >
              <div className={styles.passwordRow}>
                <Input
                  className={styles.passwordInput}
                  type={showPassword ? "text" : "password"}
                  value={password}
                  autoComplete="current-password"
                  onChange={(_, data) => setPassword(data.value)}
                />
                <Button
                  appearance="subtle"
                  aria-label={showPassword ? "隐藏密码" : "显示密码"}
                  icon={showPassword ? <EyeOffRegular /> : <EyeRegular />}
                  onClick={() => setShowPassword((value) => !value)}
                />
              </div>
            </Field>

            <Field label="显示名称" hint="只影响本机显示。">
              <Input value={displayName} onChange={(_, data) => setDisplayName(data.value)} />
            </Field>

            <Divider />

            <Text className={styles.sectionTitle}>IMAP 服务器</Text>
            <div className={styles.serverRow}>
              <Field
                label="服务器"
                required
                validationState={submitted && serverError ? "error" : "none"}
                validationMessage={submitted ? serverError : undefined}
              >
                <Input
                  value={server}
                  placeholder="imap.example.com"
                  onChange={(_, data) => setServer(data.value)}
                />
              </Field>
              <Field
                label="端口"
                required
                validationState={submitted && portError ? "error" : "none"}
                validationMessage={submitted ? portError : undefined}
              >
                <SpinButton
                  value={port}
                  min={1}
                  max={65535}
                  onChange={(_, data) => setPort(data.value ?? 1)}
                />
              </Field>
            </div>

            <Field label="加密方式">
              <Dropdown
                value={securityLabel}
                selectedOptions={[security]}
                onOptionSelect={(_, data) =>
                  setSecurity(data.optionValue as ExperimentAccount["security"])
                }
              >
                {securityOptions.map((option) => (
                  <Option key={option.value} value={option.value} text={option.label}>
                    {option.label}
                  </Option>
                ))}
              </Dropdown>
            </Field>

            {result ? (
              <MessageBar intent={result.intent}>
                <MessageBarBody>{result.text}</MessageBarBody>
              </MessageBar>
            ) : null}
          </DialogContent>
          <DialogActions>
            <DialogTrigger action="close">
              <Button appearance="secondary">取消</Button>
            </DialogTrigger>
            <Button
              appearance="secondary"
              disabled={testing}
              icon={testing ? <Spinner size="extra-tiny" /> : undefined}
              onClick={testConnection}
            >
              {testing ? "正在测试" : "测试连接"}
            </Button>
            <Button appearance="primary" disabled={testing} onClick={save}>
              保存
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  )
}
