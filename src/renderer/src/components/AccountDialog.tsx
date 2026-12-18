import { useRef } from "react"
import type { Account } from "@shared/types"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { Kbd } from "@/components/ui/kbd"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Spinner } from "@/components/ui/spinner"
import { AccountCredentialsStep, AccountFoldersStep, AccountScopeStep } from "@/components/AccountSteps"
import { useAccountForm } from "@/hooks/use-account-form"

interface AccountDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  accounts: Account[]
  /** null 表示新增；否则编辑该账户 */
  editingId: string | null
  /** 账户列表变化；新增时第二个参数带回新账户 id，调用方据此切换过去 */
  onChanged: (accounts: Account[], createdId?: string) => void
  /** 首次没有账户时的强制添加：遮罩变暗、不可关闭（Esc / 点外面 / 取消都不行），只能保存 */
  required?: boolean
}

/**
 * 账户表单：新增走三步向导（凭据 → 文件夹 → 同步范围），编辑仍是单页表单。
 * 状态与主进程调用都在 useAccountForm，弹窗只做壳与步骤切换。
 */
export function AccountDialog({ open, onOpenChange, accounts, editingId, onChanged, required = false }: AccountDialogProps) {
  const bodyRef = useRef<HTMLDivElement>(null)
  const form = useAccountForm({ open, editingId, accounts, onChanged, onOpenChange })
  const { step, setStep, wizard, dirty, test, discovering, saving, email, host, password } = form

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // 强制流程里唯一出口是「保存成功」，其它关闭请求全部忽略
        if (required && !next) return
        onOpenChange(next)
      }}
    >
      <DialogContent
        aria-describedby={undefined}
        dimmed={required}
        blockOutsideClose={required || dirty || (wizard && step > 1)}
        onEscapeKeyDown={(event) => {
          if (required) event.preventDefault()
        }}
      >
        <div className="flex h-12 shrink-0 items-center gap-2 border-b border-table-line px-4">
          <DialogTitle>{editingId ? "编辑账户" : "添加账户"}</DialogTitle>
          {wizard ? (
            <span className="ml-auto tabular-nums text-mac-caption text-mac-label-secondary" aria-live="polite">
              {step} / 3
            </span>
          ) : (
            <Kbd className="ml-auto">Esc</Kbd>
          )}
        </div>

        {/* DialogContent 只有 max-h（没有确定高度），ScrollArea 的 viewport 靠 height:100% 无法解析出
            可滚动高度，必须自己给 max-h，否则文件夹多时会被弹窗 overflow-hidden 裁掉（2026-12-18 实测） */}
        <ScrollArea
          className="max-h-[calc(86vh-112px)] min-h-0 flex-1"
          viewportRef={bodyRef}
          viewportClassName="p-4"
        >
          {step === 1 ? <AccountCredentialsStep form={form} /> : null}
          {step === 2 ? <AccountFoldersStep form={form} /> : null}
          {step === 3 ? <AccountScopeStep form={form} /> : null}
        </ScrollArea>

        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-table-line bg-mac-fill-tertiary px-4 py-3">
          {required ? null : (
            <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
              取消
            </Button>
          )}
          {wizard && step > 1 ? (
            <Button type="button" variant="secondary" onClick={() => setStep(step === 3 ? 2 : 1)} disabled={saving}>
              上一步
            </Button>
          ) : null}
          {wizard && step < 3 ? (
            <Button
              type="button"
              onClick={() => void form.goNext()}
              disabled={
                step === 1 ? test.kind === "testing" || discovering || !email || !host || !password : false
              }
            >
              {test.kind === "testing" || discovering ? <Spinner className="size-3.5" /> : null}
              下一步
            </Button>
          ) : (
            <Button
              type="button"
              onClick={form.save}
              disabled={saving || !email || !host || (!editingId && !password)}
            >
              {saving ? <Spinner className="size-3.5" /> : null}
              {editingId ? "保存修改" : "开始同步"}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
