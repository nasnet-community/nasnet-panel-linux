import * as React from "react"
import { Button as UiButton, buttonVariants as uiButtonVariants, cn, type ButtonProps as UiButtonProps } from "@nasnet-community/ui"

// nasnet-ui's Button. Its "outline" is see-through and its "secondary" is the
// grey surface; the panel draws both as a white button with a border, so plain
// buttons stand out on the grey page. A caller's own classes still win.
type Variant = UiButtonProps["variant"]
const filled = (variant: Variant): Variant => (variant === "outline" ? "secondary" : variant)
const WHITE = "bg-surface hover:bg-surface-alt"
const isPlain = (variant: Variant) => variant === "outline" || variant === "secondary"

export type ButtonProps = UiButtonProps

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(({ variant, className, ...props }, ref) => (
    <UiButton
        ref={ref}
        data-variant={filled(variant) ?? "default"}
        variant={filled(variant)}
        className={cn(isPlain(variant) && WHITE, className)}
        {...props}
    />
))
Button.displayName = "Button"

function buttonVariants(opts: Parameters<typeof uiButtonVariants>[0] = {}) {
    const classes = uiButtonVariants({ ...opts, variant: filled(opts?.variant) })
    return isPlain(opts?.variant) ? cn(classes, WHITE) : classes
}

export { Button, buttonVariants }
