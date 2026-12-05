import * as React from "react"
import { Check, CaretUpDown } from "@phosphor-icons/react"
import { Select as SelectPrimitive } from "radix-ui"
import { cn } from "@/lib/utils"

const Select = SelectPrimitive.Root
const SelectGroup = SelectPrimitive.Group
const SelectValue = SelectPrimitive.Value

/** Cupertino 的 Pop-up Button：带底的胶囊/圆角按钮 + 上下箭头。 */
function SelectTrigger({
  className,
  size = "default",
  children,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Trigger> & { size?: "default" | "sm" }) {
  return (
    <SelectPrimitive.Trigger
      data-slot="select-trigger"
      data-size={size}
      className={cn(
        "flex w-full min-w-0 items-center justify-between gap-2 rounded-[6px] bg-mac-control text-mac-body font-medium text-mac-label outline-none transition-colors",
        "whitespace-nowrap data-[placeholder]:text-mac-label-secondary active:bg-mac-control-pressed",
        "focus-visible:mac-focus-ring disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-mac-control-disabled disabled:text-mac-label-tertiary",
        "aria-invalid:mac-focus-ring",
        size === "default" ? "h-7 pl-3 pr-2" : "h-5 rounded-[5px] pl-2.5 pr-1.5 text-mac-subheadline",
        "[&_svg]:pointer-events-none [&_svg]:shrink-0",
        className
      )}
      {...props}
    >
      {children}
      <SelectPrimitive.Icon asChild>
        <CaretUpDown className={cn("shrink-0 opacity-80", size === "default" ? "size-3" : "size-2.5")} />
      </SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
  )
}

function SelectContent({
  className,
  children,
  position = "popper",
  align = "start",
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Content>) {
  return (
    <SelectPrimitive.Portal>
      <SelectPrimitive.Content
        data-slot="select-content"
        className={cn(
          "mac-material-menu relative z-50 max-h-72 min-w-[8rem] overflow-x-hidden overflow-y-auto rounded-mac-menu p-[5px] text-mac-label shadow-mac-menu outline-none",
          position === "popper" && "data-[side=bottom]:translate-y-1 data-[side=top]:-translate-y-1",
          className
        )}
        position={position}
        align={align}
        {...props}
      >
        <SelectPrimitive.Viewport
          className={cn(
            "p-0",
            position === "popper" &&
              "h-[var(--radix-select-trigger-height)] w-full min-w-[var(--radix-select-trigger-width)] scroll-my-1"
          )}
        >
          {children}
        </SelectPrimitive.Viewport>
      </SelectPrimitive.Content>
    </SelectPrimitive.Portal>
  )
}

function SelectLabel({ className, ...props }: React.ComponentProps<typeof SelectPrimitive.Label>) {
  return (
    <SelectPrimitive.Label
      data-slot="select-label"
      className={cn("px-[11px] pb-1 pt-[5px] text-mac-subheadline font-semibold text-mac-label-secondary", className)}
      {...props}
    />
  )
}

function SelectItem({ className, children, ...props }: React.ComponentProps<typeof SelectPrimitive.Item>) {
  return (
    <SelectPrimitive.Item
      data-slot="select-item"
      className={cn(
        "relative flex h-6 w-full cursor-default items-center gap-2 rounded-mac-item py-0 pl-[27px] pr-[14px] text-mac-body outline-none select-none",
        "focus:bg-mac-menu-highlight focus:text-white data-[disabled]:pointer-events-none data-[disabled]:text-mac-label-tertiary",
        className
      )}
      {...props}
    >
      <span className="absolute left-[11px] flex size-3 items-center justify-center">
        <SelectPrimitive.ItemIndicator>
          <Check className="size-3" weight="bold" />
        </SelectPrimitive.ItemIndicator>
      </span>
      <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
    </SelectPrimitive.Item>
  )
}

function SelectSeparator({ className, ...props }: React.ComponentProps<typeof SelectPrimitive.Separator>) {
  return (
    <SelectPrimitive.Separator
      data-slot="select-separator"
      className={cn("pointer-events-none mx-[11px] my-[5px] h-px bg-mac-grid", className)}
      {...props}
    />
  )
}

export { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue }
