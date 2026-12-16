import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { startTransition } from "react"
import type { InvalidationState } from "@/hooks/use-invalidation"
import type { MailDataSource } from "@/lib/data-source"
import type { Message } from "@/lib/message"
import { reportError } from "@/lib/report-error"

/**
 * 当前文件夹的邮件列表：内存缓存（切回旧文件夹先显缓存、不闪骨架屏）、
 * 按失效版本号重取（只重取当前文件夹）。
 */
export function useFolderMessages({
  dataSource,
  activeAccountId,
  folderId,
  activeLabel,
  invalidation
}: {
  dataSource: MailDataSource
  activeAccountId: string | null
  folderId: string
  activeLabel: string | null
  invalidation: InvalidationState
}) {
  const [items, setItems] = useState<Message[]>(() => dataSource.initialMessages())
  const [loading, setLoading] = useState(false)
  const itemsRef = useRef<Message[]>(items)
  /**
   * 文件夹列表的内存缓存（key = 账户|文件夹）：切回来先显示旧数据再后台刷新，
   * 避免每次切换都先闪骨架屏、等一次 IPC + SQL（2026-11-29）。
   */
  const cacheRef = useRef(new Map<string, Message[]>())

  // 当前文件夹列表的失效版本：allFolders 或该文件夹自己的失效次数
  const folderVersion = invalidation.all + (invalidation.byFolder[folderId] ?? 0)

  useEffect(() => {
    let cancelled = false
    const cacheKey = `${activeAccountId ?? ""}|${folderId}`
    const cached = cacheRef.current.get(cacheKey)
    if (cached) {
      // 切回看过的文件夹：先用缓存渲染，不闪骨架屏。
      // 整箱几百到上万行，交给 transition：输入框、页签这些紧急更新不必排在列表渲染后面
      startTransition(() => {
        setItems(cached)
        setLoading(false)
      })
    } else {
      setLoading(true)
    }
    dataSource
      .listFolderMessages(folderId)
      .then((next) => {
        if (cancelled) return
        cacheRef.current.delete(cacheKey)
        cacheRef.current.set(cacheKey, next)
        // 只留最近 8 个文件夹，避免长期运行把内存吃满
        while (cacheRef.current.size > 8) {
          const oldest = cacheRef.current.keys().next().value
          if (oldest === undefined) break
          cacheRef.current.delete(oldest)
        }
        // 列表落地同样走 transition（与缓存路径同口径）
        startTransition(() => {
          setItems(next)
          setLoading(false)
        })
      })
      .catch((error) => {
        if (!cancelled) {
          setLoading(false)
          reportError("加载邮件列表失败", error, { quiet: true })
        }
      })
    return () => {
      cancelled = true
    }
  }, [dataSource, activeAccountId, folderId, folderVersion])

  useEffect(() => {
    itemsRef.current = items
  }, [items])

  const dropFolderCache = useCallback((accountId: string | null, id: string) => {
    cacheRef.current.delete(`${accountId ?? ""}|${id}`)
  }, [])

  const dropFolderCaches = useCallback((accountId: string | null, ids: Iterable<string>) => {
    for (const id of ids) cacheRef.current.delete(`${accountId ?? ""}|${id}`)
  }, [])

  // 演示模式/搜索按标签过滤；真实模式 items 已是当前文件夹的全部
  const folderMessages = useMemo(() => {
    if (activeLabel) return items.filter((message) => message.labels.includes(activeLabel))
    return items
  }, [items, activeLabel])

  return {
    items,
    setItems,
    itemsRef,
    loading,
    setLoading,
    folderMessages,
    dropFolderCache,
    dropFolderCaches
  }
}
