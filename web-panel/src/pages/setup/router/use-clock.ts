import { useEffect, useState } from "react"

/** The time, every second while something counts down. */
export function useNow(active = true): number {
    const [now, setNow] = useState(() => Date.now())
    useEffect(() => {
        if (!active) return
        const timer = setInterval(() => setNow(Date.now()), 1000)
        return () => clearInterval(timer)
    }, [active])
    return now
}

/** 2:41, the way a clock counts down. */
export function clockText(seconds: number): string {
    const s = Math.max(0, Math.ceil(seconds))
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`
}

/** How long the router waits for the panel to be opened again. */
export const WINDOW_SECONDS = 180
