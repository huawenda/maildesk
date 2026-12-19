import { memo } from "react"
import type { Density } from "@/App"
import type { SearchScope } from "@/components/TitleBarSearch"
import { CompactMessageRow } from "@/components/message-list/CompactMessageRow"
import { StandardMessageRow } from "@/components/message-list/StandardMessageRow"
import type { CompactCols } from "@/lib/message-list-cols"
import type { Message } from "@/lib/message"

export interface RowProps {
  message: Message
  selected: boolean
  density: Density
  cols: CompactCols
  /** 是否渲染摘要行（标准两行模式为 false） */
  showSnippet: boolean
  /** 日期列够宽：日期后面加「(周X)」 */
  dateWithWeekday: boolean
  /** 标准视图的日期后是否补 HH:mm */
  showTime: boolean
  /** 紧凑表格最后一列的文件夹名（仅搜索时给） */
  folderName?: string
  highlightQuery?: string
  highlightScope?: SearchScope
  onSelect: (id: string, additive: boolean, range?: boolean) => void
  onToggleStar?: (id: string) => void
  /** 紧凑模式点圆点：read=true 标为已读 */
  onSetRead?: (id: string, read: boolean) => void
  /** 双击整行：打开 / 激活这封邮件的文档标签页 */
  onOpenTab?: (id: string) => void
}

/** 行组件 memo 化：删除一行时其余行的 message 对象身份不变，可以整片跳过重渲染 */
export const MessageRow = memo(function MessageRow(props: RowProps) {
  return props.density === "compact" ? <CompactMessageRow {...props} /> : <StandardMessageRow {...props} />
})
