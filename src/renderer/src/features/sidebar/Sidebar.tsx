import type { Ref } from "react"
import {
  AlertRegular,
  ArchiveRegular,
  AttachRegular,
  ChevronDownRegular,
  ChevronRightRegular,
  DeleteRegular,
  DocumentRegular,
  FolderRegular,
  HardDriveRegular,
  MailRegular,
  SendRegular,
  SettingsRegular,
  ArrowSyncRegular
} from "@fluentui/react-icons"
import { makeStyles, mergeClasses, tokens, Text } from "@fluentui/react-components"
import type { MockFolder, MockFolderIcon } from "../../data/types"

const folderIcons = {
  inbox: MailRegular,
  drafts: DocumentRegular,
  sent: SendRegular,
  junk: AlertRegular,
  trash: DeleteRegular,
  archive: ArchiveRegular,
  folder: FolderRegular
} satisfies Record<MockFolderIcon, unknown>

const useStyles = makeStyles({
  root: {
    display: "flex",
    flexDirection: "column",
    width: "100%",
    minHeight: 0,
    height: "100%",
    padding: tokens.spacingVerticalS,
    gap: tokens.spacingVerticalXXS,
    backgroundColor: tokens.colorNeutralBackground2,
    borderRight: `1px solid ${tokens.colorNeutralStroke2}`
  },
  account: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
    width: "100%",
    height: "28px",
    padding: `0 ${tokens.spacingHorizontalS}`,
    border: "none",
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: "transparent",
    color: tokens.colorNeutralForeground1,
    fontFamily: tokens.fontFamilyBase,
    fontWeight: tokens.fontWeightSemibold,
    fontSize: tokens.fontSizeBase200,
    textAlign: "left",
    cursor: "pointer",
    ":hover": { backgroundColor: tokens.colorNeutralBackground1Hover },
    ":focus-visible": {
      outline: `2px solid ${tokens.colorStrokeFocus2}`,
      outlineOffset: "-2px"
    }
  },
  accountText: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    flex: 1
  },
  accountChevron: {
    flexShrink: 0,
    color: tokens.colorNeutralForeground3
  },
  list: {
    display: "flex",
    flexDirection: "column",
    minHeight: 0,
    overflowY: "auto",
    gap: "1px"
  },
  groupHeader: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
    height: "28px",
    padding: `0 ${tokens.spacingHorizontalS}`,
    marginTop: tokens.spacingVerticalS,
    color: tokens.colorNeutralForeground1,
    fontSize: tokens.fontSizeBase200,
    fontWeight: tokens.fontWeightSemibold
  },
  row: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
    width: "100%",
    height: "28px",
    padding: `0 ${tokens.spacingHorizontalS}`,
    border: "none",
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: "transparent",
    color: tokens.colorNeutralForeground1,
    fontFamily: tokens.fontFamilyBase,
    fontSize: tokens.fontSizeBase200,
    cursor: "pointer",
    textAlign: "left",
    ":hover": { backgroundColor: tokens.colorNeutralBackground1Hover },
    ":focus-visible": {
      outline: `2px solid ${tokens.colorStrokeFocus2}`,
      outlineOffset: "-2px"
    }
  },
  rowSelected: {
    backgroundColor: tokens.colorNeutralBackground1Selected,
    fontWeight: tokens.fontWeightSemibold,
    ":hover": { backgroundColor: tokens.colorNeutralBackground1Selected }
  },
  rowText: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    flex: 1
  },
  count: {
    flexShrink: 0,
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase100,
    fontVariantNumeric: "tabular-nums"
  },
  bottom: {
    marginTop: "auto",
    display: "flex",
    flexDirection: "column",
    gap: "1px",
    paddingTop: tokens.spacingVerticalS
  },
  bottomRow: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
    height: "28px",
    padding: `0 ${tokens.spacingHorizontalS}`,
    border: "none",
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: "transparent",
    color: tokens.colorNeutralForeground2,
    fontFamily: tokens.fontFamilyBase,
    fontSize: tokens.fontSizeBase100,
    cursor: "pointer",
    textAlign: "left",
    ":hover": { backgroundColor: tokens.colorNeutralBackground1Hover },
    ":focus-visible": {
      outline: `2px solid ${tokens.colorStrokeFocus2}`,
      outlineOffset: "-2px"
    }
  }
})

export function Sidebar({
  folders,
  selectedFolderId,
  onSelectFolder,
  onOpenSettings,
  onOpenAttachments,
  attachmentsActive,
  accountEmail,
  onOpenAccount,
  settingsButtonRef,
  accountButtonRef
}: {
  folders: MockFolder[]
  selectedFolderId: string
  onSelectFolder: (id: string) => void
  onOpenSettings: () => void
  onOpenAttachments: () => void
  attachmentsActive: boolean
  accountEmail: string
  onOpenAccount: () => void
  settingsButtonRef?: Ref<HTMLButtonElement>
  accountButtonRef?: Ref<HTMLButtonElement>
}) {
  const styles = useStyles()
  const server = folders.filter((folder) => folder.account === "server")
  const local = folders.filter((folder) => folder.account === "local")

  const renderFolder = (folder: MockFolder) => {
    const Icon = folderIcons[folder.icon]
    const indent = `calc(${tokens.spacingHorizontalS} + ${folder.depth * 14}px)`
    if (folder.container) {
      return (
        <div key={folder.id} className={styles.row} style={{ cursor: "default", paddingLeft: indent }}>
          <ChevronDownRegular fontSize={16} />
          <Icon fontSize={16} />
          <span className={styles.rowText}>{folder.label}</span>
        </div>
      )
    }
    const selected = folder.id === selectedFolderId && !attachmentsActive
    return (
      <button
        key={folder.id}
        type="button"
        className={mergeClasses(styles.row, selected && styles.rowSelected)}
        style={{ paddingLeft: indent }}
        onClick={() => onSelectFolder(folder.id)}
        aria-current={selected ? "page" : undefined}
      >
        <Icon fontSize={16} />
        <span className={styles.rowText}>{folder.label}</span>
        {folder.count ? <span className={styles.count}>{folder.count}</span> : null}
      </button>
    )
  }

  return (
    <aside className={styles.root}>
      <button
        type="button"
        className={styles.account}
        ref={accountButtonRef}
        onClick={onOpenAccount}
        aria-label={`账户设置：${accountEmail}`}
      >
        <HardDriveRegular fontSize={16} />
        <span className={styles.accountText}>{accountEmail}</span>
        <ChevronRightRegular fontSize={12} className={styles.accountChevron} />
      </button>
      <div className={styles.list}>
        {server.map(renderFolder)}
        <div className={styles.groupHeader}>
          <ArchiveRegular fontSize={16} />
          <span className={styles.rowText}>MailDesk</span>
        </div>
        {local.map(renderFolder)}
      </div>
      <div className={styles.bottom}>
        <button
          type="button"
          className={mergeClasses(styles.bottomRow, attachmentsActive && styles.rowSelected)}
          onClick={onOpenAttachments}
          aria-current={attachmentsActive ? "page" : undefined}
        >
          <AttachRegular fontSize={16} />
          <span>附件管理</span>
        </button>
        <button type="button" className={styles.bottomRow}>
          <ArrowSyncRegular fontSize={16} />
          <Text size={100}>已同步 · 刚刚</Text>
        </button>
        <button
          type="button"
          className={styles.bottomRow}
          onClick={onOpenSettings}
          ref={settingsButtonRef}
        >
          <SettingsRegular fontSize={16} />
          <span>设置</span>
        </button>
      </div>
    </aside>
  )
}
