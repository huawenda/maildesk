import { cn } from "@/lib/utils"

/** 统一开关：与设置页同一套尺寸与颜色，不要把原生 checkbox 再带回来。 */
export function Switch({
  label,
  checked,
  disabled = false,
  onChange
}: {
  label: string
  checked: boolean
  disabled?: boolean
  onChange: (value: boolean) => void
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-label={label}
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        "flex h-5 w-9 shrink-0 items-center rounded-full px-0.5 transition-colors duration-120 motion-reduce:transition-none",
        checked ? "bg-primary" : "bg-muted-foreground/70",
        disabled && "cursor-not-allowed opacity-45"
      )}
    >
      <span
        className={cn(
          "size-4 rounded-full bg-primary-foreground transition-transform duration-120 motion-reduce:transition-none",
          checked && "translate-x-4"
        )}
      />
    </button>
  )
}
