import { useEffect, useRef } from "react"
import { Button, makeStyles, Tab, TabList, tokens } from "@fluentui/react-components"
import { AttachRegular, DismissRegular, FolderRegular, MailRegular } from "@fluentui/react-icons"
import { TABBAR_HEIGHT } from "../layout"

const useStyles = makeStyles({
  bar: {
    display: "flex",
    alignItems: "center",
    height: `${TABBAR_HEIGHT}px`,
    padding: `0 ${tokens.spacingHorizontalS}`,
    backgroundColor: tokens.colorNeutralBackground1,
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
    overflowX: "auto",
    overflowY: "hidden",
    scrollbarWidth: "none",
    "::-webkit-scrollbar": { display: "none" }
  },
  tabList: {
    minWidth: "max-content",
    flexShrink: 0
  },
  wrap: {
    position: "relative",
    display: "flex",
    alignItems: "center"
  },
  label: {
    maxWidth: "180px",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap"
  },
  close: {
    position: "absolute",
    right: `${tokens.spacingHorizontalXXS}`,
    top: "50%",
    transform: "translateY(-50%)",
    minWidth: "18px",
    width: "18px",
    height: "18px",
    padding: 0
  }
})

export interface ExperimentTab {
  id: string
  label: string
  kind: "folder" | "mail" | "attachments"
  closable: boolean
}

export function DocumentTabs({
  tabs,
  active,
  onSelect,
  onClose
}: {
  tabs: ExperimentTab[]
  active: string
  onSelect: (id: string) => void
  onClose: (id: string) => void
}) {
  const styles = useStyles()
  const barRef = useRef<HTMLDivElement>(null)
  const previousActive = useRef(active)

  // 从列表按 Enter 打开邮件页签时列表会卸载，焦点掉到 body：
  // 把焦点接到新激活的页签上，键盘流不中断。切换页签时焦点本来就在页签上，不抢。
  useEffect(() => {
    if (previousActive.current === active) return
    previousActive.current = active
    if (document.activeElement !== document.body) return
    requestAnimationFrame(() => {
      barRef.current
        ?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
        ?.focus()
    })
  }, [active])

  return (
    <div className={styles.bar} ref={barRef}>
      <TabList
        className={styles.tabList}
        size="small"
        selectedValue={active}
        onTabSelect={(_, data) => onSelect(String(data.value))}
      >
        {tabs.map((tab) => (
          <div key={tab.id} className={styles.wrap}>
            <Tab
              value={tab.id}
              icon={
                tab.kind === "folder" ? (
                  <FolderRegular />
                ) : tab.kind === "mail" ? (
                  <MailRegular />
                ) : (
                  <AttachRegular />
                )
              }
              onAuxClick={(event) => {
                if (event.button !== 1 || !tab.closable) return
                event.preventDefault()
                onClose(tab.id)
              }}
            >
              <span
                className={styles.label}
                title={tab.label}
                style={{ paddingRight: tab.closable ? tokens.spacingHorizontalXL : undefined }}
              >
                {tab.label}
              </span>
            </Tab>
            {tab.closable ? (
              <Button
                className={styles.close}
                appearance="subtle"
                size="small"
                icon={<DismissRegular fontSize={12} />}
                aria-label={`关闭 ${tab.label}`}
                title={`关闭页签（Ctrl+W）`}
                onClick={(event) => {
                  event.stopPropagation()
                  onClose(tab.id)
                }}
                onPointerDown={(event) => event.stopPropagation()}
              />
            ) : null}
          </div>
        ))}
      </TabList>
    </div>
  )
}
