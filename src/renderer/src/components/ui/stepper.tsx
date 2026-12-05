"use client"

import * as React from "react"
import { NumberField as NumberFieldPrimitive } from "@base-ui/react/number-field"
import { ChevronDownIcon, ChevronUpIcon } from "lucide-react"

import { cn } from "@/lib/utils"

// A macOS stepper: a number field with the small up and down arrows beside
// it. The arrow keys, Page Up and Page Down also step the value, and
// holding an arrow keeps stepping. Built on Base UI's Number Field, so it
// takes min, max, step, format and the rest.
function Stepper({
  className,
  size = "default",
  ...props
}: NumberFieldPrimitive.Root.Props & { size?: "sm" | "default" }) {
  return (
    <NumberFieldPrimitive.Root
      data-slot="stepper"
      data-size={size}
      className={cn("group/stepper flex w-fit items-center gap-1", className)}
      {...props}
    />
  )
}

function StepperInput({ className, ...props }: NumberFieldPrimitive.Input.Props) {
  return (
    <NumberFieldPrimitive.Input
      data-slot="stepper-input"
      className={cn(
        "h-6 w-14 min-w-0 rounded-[6px] bg-mac-field px-2 text-right text-mac-body font-medium text-mac-label tabular-nums shadow-[0_0_0_1px_var(--mac-field-border)] transition-[box-shadow] outline-none selection:bg-mac-accent/30 focus-visible:shadow-[0_0_0_1px_var(--mac-field-border),0_0_0_3.5px_color-mix(in_srgb,var(--mac-accent)_50%,transparent),inset_0_0_0_1px_color-mix(in_srgb,var(--mac-accent)_50%,transparent)] data-disabled:opacity-50 group-data-[size=sm]/stepper:h-5 group-data-[size=sm]/stepper:w-11 group-data-[size=sm]/stepper:rounded-[5px] group-data-[size=sm]/stepper:px-1.5 group-data-[size=sm]/stepper:text-mac-subheadline",
        className
      )}
      {...props}
    />
  )
}

const arrowClassName =
  "flex min-h-0 flex-1 cursor-default items-center justify-center outline-none active:bg-mac-control-pressed disabled:text-mac-label-tertiary [&_svg]:size-2.5 group-data-[size=sm]/stepper:[&_svg]:size-2"

// The up and down arrows, on a capsule.
function StepperButtons({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="stepper-buttons"
      className={cn(
        "flex h-[22px] w-[13px] shrink-0 flex-col overflow-hidden rounded-full bg-mac-control text-mac-label group-data-[disabled]/stepper:opacity-50 group-data-[size=sm]/stepper:h-[18px] group-data-[size=sm]/stepper:w-[11px]",
        className
      )}
      {...props}
    >
      <NumberFieldPrimitive.Increment aria-label="Increase" className={arrowClassName}>
        <ChevronUpIcon strokeWidth={3} />
      </NumberFieldPrimitive.Increment>
      <NumberFieldPrimitive.Decrement aria-label="Decrease" className={arrowClassName}>
        <ChevronDownIcon strokeWidth={3} />
      </NumberFieldPrimitive.Decrement>
    </div>
  )
}

export { Stepper, StepperButtons, StepperInput }
