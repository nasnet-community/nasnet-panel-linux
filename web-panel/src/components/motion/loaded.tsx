import { useEffect, useState, type HTMLAttributes, type ReactNode } from "react"
import { cn } from "@nasnet-community/ui"
import { Swap } from "./swap"

const WAIT = 200

// One skeleton right after another is still the same wait, so the second one doesn't start it again.
let waiting = 0
let since = 0

/** What stands in while something loads. It shows after 200 ms, so a quick answer never flashes. */
export function Late({ className, style, ...rest }: HTMLAttributes<HTMLDivElement>) {
    const [gone] = useState(() => (waiting ? performance.now() - since : 0))
    useEffect(() => {
        if (!waiting++) since = performance.now() - gone
        return () => { waiting-- }
    }, [gone])
    return <div className={cn("mo-late", className)} style={gone ? { animationDelay: `${WAIT - gone}ms`, ...style } : style} {...rest} />
}

export interface LoadedProps {
    ready: boolean
    skeleton?: ReactNode
    /** For what is inside, the skeleton and the real thing alike. */
    className?: string
    children?: ReactNode
}

/** The skeleton, then the real thing in its place. If nobody saw the skeleton, the real thing is simply there. */
export function Loaded({ ready, skeleton, className, children }: LoadedProps) {
    return <Swap as="div" on={ready}>{ready ? <div className={className}>{children}</div> : <Late className={className}>{skeleton}</Late>}</Swap>
}
