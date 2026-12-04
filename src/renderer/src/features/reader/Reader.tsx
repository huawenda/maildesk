import type { Ref } from "react"
import {
  Avatar,
  Button,
  Menu,
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
  Text,
  makeStyles,
  tokens
} from "@fluentui/react-components"
import {
  ArrowFitRegular,
  AttachRegular,
  CopyRegular,
  FolderArrowRightRegular,
  MailReadRegular,
  MoreHorizontalRegular,
  StarRegular
} from "@fluentui/react-icons"
import { HtmlBody } from "../../components/HtmlBody"
import type { MockMessage } from "../../data/types"
import type { TransferMode } from "../transfer/MoveCopyDialog"

const useStyles = makeStyles({
  root: {
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
    minHeight: 0,
    height: "100%",
    backgroundColor: tokens.colorNeutralBackground1
  },
  empty: {
    display: "flex",
    flex: 1,
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: tokens.spacingVerticalS,
    color: tokens.colorNeutralForeground3
  },
  header: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalM,
    padding: `${tokens.spacingVerticalL} ${tokens.spacingHorizontalXL}`,
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`
  },
  subject: {
    fontSize: tokens.fontSizeBase500,
    fontWeight: tokens.fontWeightSemibold,
    lineHeight: tokens.lineHeightBase500,
    color: tokens.colorNeutralForeground1
  },
  fromRow: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalM
  },
  fromText: {
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    minWidth: 0
  },
  actions: {
    marginLeft: "auto",
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalXXS
  },
  meta: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase100
  },
  attachments: {
    display: "flex",
    flexWrap: "wrap",
    gap: tokens.spacingHorizontalS
  },
  body: {
    flex: 1,
    minHeight: 0,
    overflow: "auto",
    padding: `${tokens.spacingVerticalL} ${tokens.spacingHorizontalXL}`,
    backgroundColor: tokens.colorNeutralBackground1
  }
})

export function Reader({
  message,
  fitWidth,
  onToggleFitWidth,
  onRequestTransfer,
  moreButtonRef
}: {
  message: MockMessage | null
  fitWidth: boolean
  onToggleFitWidth: (value: boolean) => void
  onRequestTransfer: (mode: TransferMode) => void
  moreButtonRef?: Ref<HTMLButtonElement>
}) {
  const styles = useStyles()

  if (!message) {
    return (
      <section className={styles.root}>
        <div className={styles.empty}>
          <MailReadRegular fontSize={40} />
          <Text size={300}>选择一封邮件开始阅读</Text>
        </div>
      </section>
    )
  }

  return (
    <section className={styles.root}>
      <header className={styles.header}>
        <div className={styles.subject}>{message.subject}</div>
        <div className={styles.fromRow}>
          <Avatar name={message.from} size={32} />
          <div className={styles.fromText}>
            <Text weight="semibold">{message.from}</Text>
            <span className={styles.meta}>{message.address}</span>
          </div>
          <div className={styles.actions}>
            <Button appearance="subtle" icon={<StarRegular />} aria-label="置顶" />
            <Button appearance="subtle" icon={<MailReadRegular />} aria-label="标为已读" />
            <Button appearance="subtle" icon={<AttachRegular />} aria-label="附件" />
            <Button
              appearance={fitWidth ? "primary" : "subtle"}
              icon={<ArrowFitRegular />}
              aria-label="适配宽度"
              aria-pressed={fitWidth}
              title="适配宽度"
              onClick={() => onToggleFitWidth(!fitWidth)}
            />
            <Menu>
              <MenuTrigger disableButtonEnhancement>
                <Button
                  appearance="subtle"
                  icon={<MoreHorizontalRegular />}
                  aria-label="更多"
                  ref={moreButtonRef}
                />
              </MenuTrigger>
              <MenuPopover>
                <MenuList>
                  <MenuItem
                    icon={<FolderArrowRightRegular />}
                    onClick={() => onRequestTransfer("move")}
                  >
                    移动到文件夹…
                  </MenuItem>
                  <MenuItem icon={<CopyRegular />} onClick={() => onRequestTransfer("copy")}>
                    复制到文件夹…
                  </MenuItem>
                </MenuList>
              </MenuPopover>
            </Menu>
          </div>
        </div>
        {message.attachments.length > 0 ? (
          <div className={styles.attachments}>
            {message.attachments.map((attachment) => (
              <Button
                key={attachment.id}
                appearance="outline"
                size="small"
                icon={<AttachRegular />}
                title={`${attachment.name} · ${attachment.size}`}
              >
                {attachment.name}
              </Button>
            ))}
          </div>
        ) : null}
      </header>
      <div className={styles.body}>
        <HtmlBody
          key={message.id}
          html={message.bodyHtml ?? ""}
          remoteImages={false}
          fitWidth={fitWidth}
          fontSize={14}
        />
      </div>
    </section>
  )
}
