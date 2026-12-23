import type { HTMLAttributes } from "react"
import { cn } from "@nasnet-community/ui"

const LAST = 20

export interface DrainProps extends HTMLAttributes<HTMLDivElement> {
    /** Seconds that are left, from useSecondsLeft: the same number the words next to it say. */
    left: number
    /** The whole time it had, in seconds. */
    total: number
}

/** A bar that empties with the time. It says nothing by itself: put the time in words next to it. */
export function Drain({ left, total, className, style, ...rest }: DrainProps) {
    const part = Math.min(1, Math.max(0, left / total))
    return (
        <div
            aria-hidden data-last={left <= LAST || undefined}
            className={cn("mo-drain h-1 rounded-full bg-warning data-last:bg-destructive", className)} style={{ transform: `scaleX(${part})`, ...style }} {...rest}
        />
    )
}
