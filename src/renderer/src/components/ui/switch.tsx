import { Switch as SwitchPrimitive } from "@base-ui/react/switch"
import { cn } from "@/lib/utils"

/** 统一开关：Cupertino 的 macOS 胶囊轨道 + 药丸滑块（2026-12-05 换）。 */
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
    <SwitchPrimitive.Root
      aria-label={label}
      checked={checked}
      disabled={disabled}
      onCheckedChange={onChange}
      className={cn(
        "peer group/switch inline-flex h-5 w-9 shrink-0 cursor-default items-center rounded-full px-0.5 transition-colors outline-none",
        "focus-visible:mac-focus-ring data-disabled:cursor-not-allowed data-disabled:opacity-40",
        "data-checked:bg-mac-accent data-unchecked:bg-black/[0.085] dark:data-unchecked:bg-white/[0.085]"
      )}
    >
      <SwitchPrimitive.Thumb
        className={cn(
          "pointer-events-none block size-4 rounded-full bg-white shadow-[0_0_0_0.5px_rgb(0_0_0/0.04),0_1px_2px_rgb(0_0_0/0.12)] transition-transform duration-200",
          "data-unchecked:translate-x-0 data-checked:translate-x-4"
        )}
      />
    </SwitchPrimitive.Root>
  )
}
