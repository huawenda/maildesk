"use client"

import { Radio as RadioPrimitive } from "@base-ui/react/radio"
import { RadioGroup as RadioGroupPrimitive } from "@base-ui/react/radio-group"

import { cn } from "@/lib/utils"

function RadioGroup({
  className,
  ...props
}: RadioGroupPrimitive.Props) {
  return (
    <RadioGroupPrimitive
      data-slot="radio-group"
      className={cn("grid gap-2", className)}
      {...props}
    />
  )
}

// A macOS 27 radio button: a 16px circle, filled with the accent color and a
// white dot when selected.
function RadioGroupItem({
  className,
  ...props
}: RadioPrimitive.Root.Props) {
  return (
    <RadioPrimitive.Root
      data-slot="radio-group-item"
      className={cn(
        "flex aspect-square size-4 shrink-0 items-center justify-center rounded-full bg-mac-fill-primary text-white outline-none focus-visible:mac-focus-ring active:bg-black/19 data-disabled:cursor-not-allowed data-disabled:opacity-40 aria-invalid:mac-focus-ring data-checked:bg-mac-accent dark:active:bg-white/19 group-data-[inactive]/window:data-checked:bg-black/14 group-data-[inactive]/window:data-checked:text-black/70 dark:group-data-[inactive]/window:data-checked:bg-white/18 dark:group-data-[inactive]/window:data-checked:text-white/70",
        className
      )}
      {...props}
    >
      <RadioPrimitive.Indicator
        data-slot="radio-group-indicator"
        className="flex items-center justify-center"
      >
        <span className="size-[4.8px] rounded-full bg-current" />
      </RadioPrimitive.Indicator>
    </RadioPrimitive.Root>
  )
}

export { RadioGroup, RadioGroupItem }
