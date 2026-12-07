import { Suspense, useState, type ReactNode } from "react"

/**
 * 低频弹窗的延迟挂载：只有第一次 `open` 之后才真正渲染 children（因此 React.lazy 的
 * import() 也是第一次打开时才发生），之后保持挂载，让 Base UI 的关闭动画能正常播完。
 *
 * 直接把对话框写成 `open={x}` 是没用的——组件本身一直在渲染，lazy 的 chunk 会跟着首屏一起加载。
 */
export function Deferred({ open, children }: { open: boolean; children: ReactNode }) {
  const [mounted, setMounted] = useState(open)
  // 渲染期更新派生态是 React 支持的写法（条件 setState），比 useEffect 少一次空渲染
  if (open && !mounted) setMounted(true)
  if (!mounted) return null
  return <Suspense fallback={null}>{children}</Suspense>
}
