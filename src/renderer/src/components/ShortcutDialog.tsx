import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"

const GROUPS: { title: string; rows: [string[], string][] }[] = [
  {
    title: "列表",
    rows: [
      [["J", "↓"], "下一条"],
      [["K", "↑"], "上一条"],
      [["Enter"], "把当前邮件标为已读"],
      [["U"], "标记未读"],
      [["S"], "置顶 / 取消置顶"],
      [["Shift", "U"], "当前列表全部标为已读"],
      [["Ctrl", "A"], "选中整个当前列表"],
      [["Delete", "Backspace"], "删除（垃圾箱内为永久删除）"]
    ]
  },
  {
    title: "全局",
    rows: [
      [["Ctrl", "K"], "搜索"],
      [["/"], "搜索"],
      [["Ctrl", "R"], "手动同步"],
      [["Ctrl", "Tab"], "切换到下一个页签（Shift 反向）"],
      [["Ctrl", "W"], "关闭当前页签"],
      [["Ctrl", ","], "打开设置"],
      [["?"], "打开这份快捷键表"],
      [["Esc"], "取消多选 / 清空搜索 / 关闭弹窗"]
    ]
  },
  {
    title: "阅读与附件",
    rows: [
      [["F"], "切换适配宽度"],
      [["双击"], "打开附件 / 在新页签打开邮件"],
      [["Enter"], "焦点在附件卡片时打开"],
      [["Esc"], "收起发件人抽屉或关闭预览"]
    ]
  }
]

export function ShortcutDialog({
  open,
  onOpenChange
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[min(520px,calc(100vw-48px))]">
        <div className="flex h-12 shrink-0 items-center border-b border-table-line px-4">
          <DialogTitle>键盘快捷键</DialogTitle>
        </div>
        <div className="scrollbar-overlay flex max-h-[70vh] flex-col gap-4 overflow-y-auto px-4 py-4">
          <DialogDescription className="sr-only">MailDesk 的键盘快捷键与鼠标约定</DialogDescription>
          {GROUPS.map((group) => (
            <section key={group.title}>
              <h3 className="mb-1.5 text-mac-subheadline font-semibold text-muted-foreground">{group.title}</h3>
              <div className="divide-y divide-table-line rounded-lg border border-border">
                {group.rows.map(([keys, label]) => (
                  <div key={label} className="flex items-center justify-between gap-4 px-3 py-2">
                    <span className="text-mac-callout text-foreground">{label}</span>
                    <span className="flex shrink-0 items-center gap-1">
                      {keys.map((key) => (
                        <kbd
                          key={key}
                          className="rounded border border-border bg-muted px-1.5 py-0.5 text-mac-subheadline tabular-nums text-muted-foreground"
                        >
                          {key}
                        </kbd>
                      ))}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  )
}
