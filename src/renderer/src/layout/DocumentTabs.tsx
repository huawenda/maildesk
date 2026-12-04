import { Button, makeStyles, Tab, TabList, tokens } from "@fluentui/react-components"
import { DismissRegular, FolderRegular, MailRegular } from "@fluentui/react-icons"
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
  kind: "folder" | "mail"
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
  return (
    <div className={styles.bar}>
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
              icon={tab.kind === "folder" ? <FolderRegular /> : <MailRegular />}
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
                tabIndex={-1}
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
