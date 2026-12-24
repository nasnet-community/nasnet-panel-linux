import { useEffect, useEffectEvent, useState } from "react"
import type { FirstConnection } from "@/lib/types/setup"

const PATIENCE_SECONDS = 120

export type PhoneStep = "scan" | "no-connection" | "connected"

interface Waiting {
    /** The last answer about the phone. */
    data: FirstConnection | undefined
    /** The page that is open, one of PhoneStep. */
    step: string
    go: (step: PhoneStep) => void
    /** Somebody waited for it and it came. */
    onArrive?: () => void
}

/** Waits for the first phone: turns to the page that fits, and after 2 minutes to what may be wrong. */
export function usePhoneWait({ data, step, go, onArrive }: Waiting) {
    // Seconds that had passed when the code was last put up.
    const [since, setSince] = useState(0)
    // The last word before somebody got in: that page stays as it is until it leaves.
    const [before, setBefore] = useState<FirstConnection>()
    if (data && !data.connected && data !== before) setBefore(data)

    const follow = useEffectEvent(() => {
        if (!data) return
        if (data.connected) {
            if (step === "connected") return
            // Only worth a celebration for somebody who waited for it.
            if (before) onArrive?.()
            go("connected")
        } else if (step === "connected") {
            go("scan")
        } else if (step === "scan" && data.seconds_waiting - since >= PATIENCE_SECONDS) {
            go("no-connection")
        }
    })
    useEffect(() => follow(), [data, step])

    return {
        before,
        /** Call it when the code is put up once more. */
        waitAgain: () => setSince(data?.seconds_waiting ?? 0),
    }
}
