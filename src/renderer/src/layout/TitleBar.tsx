import { useEffect, useState, type CSSProperties } from "react"
import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  DialogTrigger,
  Menu,
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
  Tooltip,
  makeStyles,
  mergeClasses,
  tokens
} from "@fluentui/react-components"
import {
  DismissRegular,
  NavigationRegular,
  PanelLeftContractRegular,
  PanelLeftExpandRegular,
  SquareMultipleRegular,
  SquareRegular,
  SubtractRegular,
  WeatherMoonRegular,
  WeatherSunnyRegular
} from "@fluentui/react-icons"
import { mail } from "../lib/ipc"
import { TITLEBAR_HEIGHT } from "../layout"
import type { ExperimentThemeMode } from "../theme/experiment-theme"

const useStyles = makeStyles({
  root: {
    display: "flex",
    alignItems: "center",
    height: `${TITLEBAR_HEIGHT}px`,
    padding: `0 ${tokens.spacingHorizontalS}`,
    gap: tokens.spacingHorizontalS,
    backgroundColor: tokens.colorNeutralBackground2,
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`
  },
  drag: {
    flex: 1,
    height: "100%",
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalS
  },
  noDrag: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalXXS
  },
  title: {
    fontSize: tokens.fontSizeBase200,
    fontWeight: tokens.fontWeightSemibold,
    color: tokens.colorNeutralForeground2,
    paddingLeft: tokens.spacingHorizontalXS
  },
  windowButton: {
    minWidth: "32px",
    height: "28px"
  },
  closeButton: {
    minWidth: "32px",
    height: "28px",
    ":hover": {
      backgroundColor: tokens.colorPaletteRedBackground2,
      color: tokens.colorPaletteRedForeground1
    }
  },
  divider: {
    width: "1px",
    height: "16px",
    backgroundColor: tokens.colorNeutralStroke2,
    margin: `0 ${tokens.spacingHorizontalXS}`
  }
})

const stopDrag: CSSProperties = { WebkitAppRegion: "no-drag" } as CSSProperties

export function TitleBar({
  themeMode,
  sidebarCollapsed,
  onToggleTheme,
  onToggleSidebar
}: {
  themeMode: ExperimentThemeMode
  sidebarCollapsed: boolean
  onToggleTheme: () => void
  onToggleSidebar: () => void
}) {
  const styles = useStyles()
  const [maximized, setMaximized] = useState(false)
  const [aboutOpen, setAboutOpen] = useState(false)

  useEffect(() => {
    return mail.app.onMaximizeChange(setMaximized)
  }, [])

  return (
    <header className={styles.root} style={{ WebkitAppRegion: "drag" } as CSSProperties}>
      <div className={styles.drag}>
        <div className={styles.noDrag} style={stopDrag}>
          <Menu>
            <MenuTrigger disableButtonEnhancement>
              <Button appearance="subtle" icon={<NavigationRegular />} aria-label="菜单" />
            </MenuTrigger>
            <MenuPopover>
              <MenuList>
                <MenuItem onClick={onToggleSidebar}>收起 / 展开侧栏</MenuItem>
                <MenuItem onClick={() => setAboutOpen(true)}>关于 MailDesk</MenuItem>
              </MenuList>
            </MenuPopover>
          </Menu>
          <Tooltip content={sidebarCollapsed ? "展开侧栏" : "收起侧栏"} relationship="label">
            <Button
              appearance="subtle"
              icon={sidebarCollapsed ? <PanelLeftExpandRegular /> : <PanelLeftContractRegular />}
              aria-label={sidebarCollapsed ? "展开侧栏" : "收起侧栏"}
              onClick={onToggleSidebar}
            />
          </Tooltip>
        </div>
        <span className={styles.title}>MailDesk · Fluent 实验</span>
      </div>

      <div className={styles.noDrag} style={stopDrag}>
        <Tooltip content={themeMode === "dark" ? "切换到浅色" : "切换到深色"} relationship="label">
          <Button
            appearance="subtle"
            icon={themeMode === "dark" ? <WeatherSunnyRegular /> : <WeatherMoonRegular />}
            aria-label="切换深浅主题"
            onClick={onToggleTheme}
          />
        </Tooltip>
        <span className={styles.divider} />
        <Tooltip content="最小化" relationship="label">
          <Button
            className={styles.windowButton}
            appearance="subtle"
            icon={<SubtractRegular />}
            aria-label="最小化"
            onClick={() => void mail.app.minimizeWindow()}
          />
        </Tooltip>
        <Tooltip content={maximized ? "还原" : "最大化"} relationship="label">
          <Button
            className={styles.windowButton}
            appearance="subtle"
            icon={maximized ? <SquareMultipleRegular /> : <SquareRegular />}
            aria-label={maximized ? "还原" : "最大化"}
            onClick={() => void mail.app.toggleMaximizeWindow()}
          />
        </Tooltip>
        <Tooltip content="关闭" relationship="label">
          <Button
            className={mergeClasses(styles.windowButton, styles.closeButton)}
            appearance="subtle"
            icon={<DismissRegular />}
            aria-label="关闭"
            onClick={() => void mail.app.closeWindow()}
          />
        </Tooltip>
      </div>

      <Dialog open={aboutOpen} onOpenChange={(_, data) => setAboutOpen(data.open)}>
        <DialogSurface>
          <DialogBody>
            <DialogTitle>关于 MailDesk</DialogTitle>
            <DialogContent>
              Fluent 前端实验 M4。数据为假数据，不连接账户与同步。
            </DialogContent>
            <DialogActions>
              <DialogTrigger disableButtonEnhancement>
                <Button appearance="secondary">关闭</Button>
              </DialogTrigger>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </header>
  )
}
