/** 纯文本块：整块都以 `>` 开头时按引用渲染（左侧竖线 + 次要文字），其余保留原始换行与缩进。 */
export function PlainBodyBlock({ text }: { text: string }) {
  const lines = text.split("\n")
  const isQuote = lines.length > 0 && lines.every((line) => line.trimStart().startsWith(">"))
  if (isQuote) {
    const quote = lines.map((line) => line.replace(/^\s*>\s?/, "")).join("\n")
    return (
      <blockquote className="border-l-2 border-border pl-3 text-muted-foreground">
        <span className="whitespace-pre-wrap break-words">{quote}</span>
      </blockquote>
    )
  }
  return <p className="whitespace-pre-wrap break-words">{text}</p>
}
