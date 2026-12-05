import { Switch as SwitchPrimitive } from "@base-ui/react/switch"
import { cn } from "@/lib/utils"

type SwitchSize = "mini" | "sm" | "default" | "lg"

/**
 * 统一开关：Cupertino 的 macOS 27 胶囊轨道 + 药丸滑块（2026-12-05 换，2026-12-07 对齐官方 switch）。
 * 尺寸：mini 36×16（滑块 21×13）· sm 44×20（26×16）· default 54×24（32×20）· lg 64×28（38×24）。
 * 注意滑块是横向药丸，不是正圆——这是 macOS 27 与旧版 Toggle 最直观的区别。
 */
export function Switch({
  label,
  checked,
  disabled = false,
  onChange,
  size = "mini",
  className
}: {
  label: string
  checked: boolean
  disabled?: boolean
  onChange: (value: boolean) => void
  size?: SwitchSize
  className?: string
}) {
  return (
    <SwitchPrimitive.Root
      aria-label={label}
      checked={checked}
      disabled={disabled}
      onCheckedChange={onChange}
      data-size={size}
      className={cn(
        "peer group/switch inline-flex shrink-0 items-center rounded-full transition-colors outline-none focus-visible:mac-focus-ring data-disabled:cursor-not-allowed data-disabled:opacity-40",
        "data-checked:bg-mac-accent data-unchecked:bg-black/[0.085] dark:data-unchecked:bg-white/[0.085]",
        "data-[size=mini]:h-4 data-[size=mini]:w-9 data-[size=mini]:px-[1.5px] data-[size=sm]:h-5 data-[size=sm]:w-11 data-[size=sm]:px-0.5 data-[size=default]:h-6 data-[size=default]:w-[54px] data-[size=default]:px-0.5 data-[size=lg]:h-7 data-[size=lg]:w-16 data-[size=lg]:px-0.5",
        className
      )}
    >
      <SwitchPrimitive.Thumb
        className={cn(
          "pointer-events-none block rounded-full bg-white shadow-[0_3px_36px_rgb(0_0_0/0.05),0_0_0_0.5px_rgb(0_0_0/0.04),0_1px_2px_rgb(0_0_0/0.12)] transition-transform duration-200 dark:shadow-none",
          "group-data-[size=mini]/switch:h-[13px] group-data-[size=mini]/switch:w-[21px] group-data-[size=sm]/switch:h-4 group-data-[size=sm]/switch:w-[26px] group-data-[size=default]/switch:h-5 group-data-[size=default]/switch:w-8 group-data-[size=lg]/switch:h-6 group-data-[size=lg]/switch:w-[38px]",
          "data-unchecked:translate-x-0 group-data-[size=mini]/switch:data-checked:translate-x-3 group-data-[size=sm]/switch:data-checked:translate-x-3.5 group-data-[size=default]/switch:data-checked:translate-x-[18px] group-data-[size=lg]/switch:data-checked:translate-x-[22px]"
        )}
      />
    </SwitchPrimitive.Root>
  )
}
