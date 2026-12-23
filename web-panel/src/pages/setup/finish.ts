import { useEffect, useState } from "react"

// Only in memory: after a reload the setup is simply done.
let through = false

/** The setup got through, and nobody has seen the result yet. */
export function setupGotThrough() {
    through = true
}

/** True once per setup, when its result comes on the page for the first time. */
export function useFinish(shown: boolean): boolean {
    const [on, setOn] = useState(false)
    useEffect(() => {
        if (shown && !through) return
        // After the page has been drawn: the light runs through a machine that is there.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setOn(shown)
        if (shown) through = false
    }, [shown])
    return on && shown
}
