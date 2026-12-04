import { Avatar, Button, makeStyles, Text, tokens } from "@fluentui/react-components"
import { MailReadRegular, StarRegular, MoreHorizontalRegular, AttachRegular } from "@fluentui/react-icons"
import type { MockMessage } from "../../data/types"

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
  body: {
    flex: 1,
    minHeight: 0,
    overflowY: "auto",
    padding: `${tokens.spacingVerticalL} ${tokens.spacingHorizontalXL}`,
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalS
  },
  bodyText: {
    color: tokens.colorNeutralForeground2,
    lineHeight: tokens.lineHeightBase400,
    maxWidth: "760px"
  },
  placeholder: {
    border: `1px dashed ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusLarge,
    padding: tokens.spacingVerticalL,
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase200
  },
  meta: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase100
  }
})

export function Reader({ message }: { message: MockMessage | null }) {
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
            <Button appearance="subtle" icon={<MoreHorizontalRegular />} aria-label="更多" />
          </div>
        </div>
      </header>
      <div className={styles.body}>
        <p className={styles.bodyText}>{message.snippet}</p>
        <div className={styles.placeholder}>
          M0 静态壳：邮件正文将在 M3 接入现有 iframe 渲染（保留源版式，不套 Fluent 字体）。
        </div>
      </div>
    </section>
  )
}
