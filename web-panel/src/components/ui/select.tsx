import * as React from "react"
import { SelectTrigger as UiSelectTrigger, cn } from "@nasnet-community/ui"

// nasnet-ui's trigger fills its row; the panel's toolbars expect it to fit
// its value, so keep that unless a page sets a width. It is also filled white
// (bg-surface), like the panel's inputs, instead of nasnet-ui's light grey.
const SelectTrigger = React.forwardRef<
  React.ElementRef<typeof UiSelectTrigger>,
  React.ComponentPropsWithoutRef<typeof UiSelectTrigger>
>(({ className, ...props }, ref) => <UiSelectTrigger ref={ref} className={cn("w-fit bg-surface", className)} {...props} />)
SelectTrigger.displayName = "SelectTrigger"

export { SelectTrigger }
export {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectValue,
} from "@nasnet-community/ui"
