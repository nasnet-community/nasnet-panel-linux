import { useEffect, useState } from "react"

/** Now, looked at again every so often. */
export function useNow(everyMs: number, offset = 0): number {
    const [now, setNow] = useState(() => Date.now())
    useEffect(() => {
        const id = setInterval(() => setNow(Date.now()), everyMs)
        return () => clearInterval(id)
    }, [everyMs])
    return now + offset
}

/** How far the panel's clock is ahead of this browser's, from an answer that ends at its "now". */
export function clockOffset(panelNow: string | undefined, readAt: number): number {
    const off = panelNow ? Date.parse(panelNow) - readAt : 0
    // The answer was on its way for a moment, that is no difference.
    return Number.isFinite(off) && Math.abs(off) > 5000 ? off : 0
}
