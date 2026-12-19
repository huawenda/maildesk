import { memo } from "react"
import { cn } from "@/lib/utils"

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/** 把命中的关键词包成 <mark>；选中行反色，避免蓝底上的淡蓝块糊在一起 */
export const Highlighted = memo(function Highlighted({
  text,
  query
}: {
  text: string
  query: string
  selected: boolean
}) {
  const keyword = query.trim()
  if (!keyword) return <>{text}</>
  const parts = text.split(new RegExp("(" + escapeRegExp(keyword) + ")", "gi"))
  const lower = keyword.toLowerCase()
  return (
    <>
      {parts.map((part, index) =>
        part.toLowerCase() === lower ? (
          <mark
            key={index}
            className={cn(
              "rounded-[2px] text-inherit",
              // 深色下 primary/25 几乎和底色融在一起，换暖色高亮（amber）才看得出来
              "bg-mac-accent/25"
            )}
          >
            {part}
          </mark>
        ) : (
          part
        )
      )}
    </>
  )
})
