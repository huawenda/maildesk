import { useEffect, useMemo, useState } from "react"
import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  DialogTrigger,
  Dropdown,
  Field,
  Option,
  Text,
  makeStyles,
  tokens
} from "@fluentui/react-components"
import { DismissRegular } from "@fluentui/react-icons"
import type { MockFolder } from "../../data/types"
import { TRANSFER_DIALOG_WIDTH } from "../../layout"

export type TransferMode = "move" | "copy"

const useStyles = makeStyles({
  surface: {
    width: `${TRANSFER_DIALOG_WIDTH}px`,
    maxWidth: `calc(100vw - ${tokens.spacingHorizontalXXL} * 2)`
  },
  content: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalL
  },
  hint: {
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase200
  }
})

export function MoveCopyDialog({
  open,
  mode,
  count,
  subject,
  folders,
  currentFolderId,
  onOpenChange,
  onConfirm
}: {
  open: boolean
  mode: TransferMode
  count: number
  subject?: string
  folders: MockFolder[]
  currentFolderId: string
  onOpenChange: (open: boolean) => void
  onConfirm: (targetId: string) => void
}) {
  const styles = useStyles()
  const [targetId, setTargetId] = useState<string | null>(null)

  const options = useMemo(() => {
    return folders
      .filter((folder) => folder.account === "server" && !folder.container)
      .filter((folder) => folder.id !== currentFolderId)
      .map((folder) => ({
        id: folder.id,
        path: folder.depth > 0 ? `其他文件夹 / ${folder.label}` : folder.label
      }))
  }, [folders, currentFolderId])

  useEffect(() => {
    if (!open) return
    setTargetId(options[0]?.id ?? null)
  }, [open, options])

  const target = options.find((option) => option.id === targetId) ?? null
  const title = mode === "move" ? "移动邮件" : "复制邮件"
  const actionLabel = mode === "move" ? "移动" : "复制"

  return (
    <Dialog open={open} onOpenChange={(_, data) => onOpenChange(data.open)}>
      <DialogSurface className={styles.surface} aria-label={title}>
        <DialogBody>
          <DialogTitle
            action={
              <DialogTrigger action="close">
                <Button appearance="subtle" aria-label="关闭" icon={<DismissRegular />} />
              </DialogTrigger>
            }
          >
            {title}
          </DialogTitle>
          <DialogContent className={styles.content}>
            <div>
              <Text>{count > 1 ? `${count} 封邮件` : subject || "(无主题)"}</Text>
              <div className={styles.hint}>
                {mode === "move" ? "邮件会从当前文件夹移走。" : "邮件会保留在原文件夹。"}
              </div>
            </div>
            <Field label="目标文件夹" required>
              <Dropdown
                placeholder="选择文件夹"
                value={target?.path ?? ""}
                selectedOptions={targetId ? [targetId] : []}
                onOptionSelect={(_, data) => setTargetId(data.optionValue ?? null)}
              >
                {options.map((option) => (
                  <Option key={option.id} value={option.id} text={option.path}>
                    {option.path}
                  </Option>
                ))}
              </Dropdown>
            </Field>
          </DialogContent>
          <DialogActions>
            <DialogTrigger action="close">
              <Button appearance="secondary">取消</Button>
            </DialogTrigger>
            <Button
              appearance="primary"
              disabled={!target}
              onClick={() => {
                if (!target) return
                onConfirm(target.id)
                onOpenChange(false)
              }}
            >
              {actionLabel}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  )
}
