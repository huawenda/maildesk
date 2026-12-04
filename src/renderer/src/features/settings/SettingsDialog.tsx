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
  Radio,
  RadioGroup,
  Switch,
  Text,
  makeStyles,
  tokens
} from "@fluentui/react-components"
import { DismissRegular } from "@fluentui/react-icons"
import { SETTINGS_DIALOG_WIDTH } from "../../layout"
import type { ExperimentThemeMode } from "../../theme/experiment-theme"

const useStyles = makeStyles({
  surface: {
    width: `${SETTINGS_DIALOG_WIDTH}px`,
    maxWidth: `calc(100vw - ${tokens.spacingHorizontalXXL} * 2)`
  },
  content: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalL
  },
  section: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalS
  },
  sectionTitle: {
    fontWeight: tokens.fontWeightSemibold
  },
  hint: {
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase200
  },
  radioRow: {
    display: "flex",
    gap: tokens.spacingHorizontalXL
  }
})

export function SettingsDialog({
  open,
  onOpenChange,
  themeMode,
  onThemeModeChange,
  sidebarCollapsed,
  onSidebarCollapsedChange,
  fitWidth,
  onFitWidthChange
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  themeMode: ExperimentThemeMode
  onThemeModeChange: (mode: ExperimentThemeMode) => void
  sidebarCollapsed: boolean
  onSidebarCollapsedChange: (value: boolean) => void
  fitWidth: boolean
  onFitWidthChange: (value: boolean) => void
}) {
  const styles = useStyles()

  return (
    <Dialog open={open} onOpenChange={(_, data) => onOpenChange(data.open)}>
      <DialogSurface className={styles.surface} aria-label="设置">
        <DialogBody>
          <DialogTitle
            action={
              <DialogTrigger action="close">
                <Button appearance="subtle" aria-label="关闭设置" icon={<DismissRegular />} />
              </DialogTrigger>
            }
          >
            设置
          </DialogTitle>
          <DialogContent className={styles.content}>
            <section className={styles.section}>
              <Text className={styles.sectionTitle}>外观</Text>
              <RadioGroup
                value={themeMode}
                onChange={(_, data) => onThemeModeChange(data.value as ExperimentThemeMode)}
              >
                <div className={styles.radioRow}>
                  <Radio value="light" label="浅色" />
                  <Radio value="dark" label="深色" />
                </div>
              </RadioGroup>
              <span className={styles.hint}>
                {themeMode === "light"
                  ? "使用 Fluent 默认浅色主题。"
                  : "使用 Fluent 默认深色主题；邮件正文保持源配色。"}
              </span>
            </section>

            <Divider />

            <section className={styles.section}>
              <Text className={styles.sectionTitle}>侧栏</Text>
              <Switch
                checked={sidebarCollapsed}
                onChange={(_, data) => onSidebarCollapsedChange(data.checked)}
                label="启动时折叠侧栏"
              />
              <span className={styles.hint}>折叠后可从标题栏的菜单按钮重新展开。</span>
            </section>

            <Divider />

            <section className={styles.section}>
              <Text className={styles.sectionTitle}>阅读</Text>
              <Switch
                checked={fitWidth}
                onChange={(_, data) => onFitWidthChange(data.checked)}
                label="默认适配邮件宽度"
              />
              <span className={styles.hint}>宽邮件会按阅读区宽度等比缩小，关闭时保留源版式。</span>
            </section>
          </DialogContent>
          <DialogActions>
            <DialogTrigger action="close">
              <Button appearance="primary">完成</Button>
            </DialogTrigger>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  )
}
