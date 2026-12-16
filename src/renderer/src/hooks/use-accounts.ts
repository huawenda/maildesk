import { useEffect, useState } from "react"
import type { Account } from "@shared/types"
import { mail } from "@/lib/ipc"
import { reportError } from "@/lib/report-error"

/** 当前账户选择持久化：重启后回到上次看的那家，找不到就回落到第一个账户。 */
const ACTIVE_ACCOUNT_KEY = "maildesk.activeAccount"

const readActiveAccount = (): string | null => {
  try {
    return window.localStorage.getItem(ACTIVE_ACCOUNT_KEY)
  } catch {
    return null
  }
}

/** 账户清单、当前账户、强制添加流程与版本号。 */
export function useAccounts() {
  const [accounts, setAccounts] = useState<Account[]>([])
  const [activeAccountId, setActiveAccountId] = useState<string | null>(null)
  // 首次进入时一个账户都没有：强制弹出添加账户，保存成功前不能关（2026-11-29 用户要求）
  const [onboarding, setOnboarding] = useState(false)
  const [version, setVersion] = useState<string>()

  useEffect(() => {
    let cancelled = false
    mail.accounts
      .list()
      .then((list) => {
        if (cancelled) return
        setAccounts(list)
        setActiveAccountId((current) => {
          if (current) return current
          const saved = readActiveAccount()
          return (saved && list.some((account) => account.id === saved) ? saved : null) ?? list[0]?.id ?? null
        })
        // 只有「启动时一个账户都没有」才进入强制添加流程；运行中删光最后一个账户不重复弹
        if (list.length === 0) setOnboarding(true)
      })
      .catch((error) => reportError("加载账户失败", error, { quiet: true }))
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (!activeAccountId) return
    try {
      window.localStorage.setItem(ACTIVE_ACCOUNT_KEY, activeAccountId)
    } catch {
      // 隐私模式写不进去不影响功能
    }
  }, [activeAccountId])

  useEffect(() => {
    mail.app
      .getInfo()
      .then((info) => setVersion(info.version))
      .catch(() => setVersion(undefined))
  }, [])

  return {
    accounts,
    setAccounts,
    activeAccountId,
    setActiveAccountId,
    onboarding,
    setOnboarding,
    version
  }
}
