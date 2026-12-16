import type { useDocumentTabs } from "@/hooks/use-document-tabs"
import { SYNC_TAB_ID } from "@/hooks/use-document-tabs"

export interface DocTabItem {
  id: string
  label: string
  title: string
  closable: boolean
  kind: "folder" | "mail" | "attachments" | "sync"
}

/** 文档页签清单：第一个固定是当前文件夹，邮件/附件/同步页签按打开顺序追加。 */
export function buildDocTabs(
  tabs: ReturnType<typeof useDocumentTabs>,
  folderTabLabel: string
): DocTabItem[] {
  return [
    { id: "folder", label: folderTabLabel, title: folderTabLabel, closable: false, kind: "folder" },
    ...tabs.tabs.map((tab) =>
      tab.kind === "attachments"
        ? { id: "attachments", label: "附件管理", title: "附件管理", closable: true, kind: "attachments" as const }
        : tab.kind === "sync"
          ? { id: SYNC_TAB_ID, label: "同步状态", title: "同步状态", closable: true, kind: "sync" as const }
          : {
              id: tab.message.id,
              label: tab.message.subject || "(无主题)",
              title: tab.message.subject,
              closable: true,
              kind: "mail" as const
            }
    )
  ]
}
