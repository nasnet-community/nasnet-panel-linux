import { useCallback, useState } from "react"
import { useDetect, useStartDetect } from "@/lib/queries"
import { useNetworkInterfaces } from "@/lib/queries/use-network"
import type { DetectView } from "@/lib/types/setup"
import { plainPorts } from "./model"

/** The search for the lines, and the ports as they are right now. */
export function useDetection(follow: boolean) {
    const [asked, setAsked] = useState(false)
    // A running check has no suggestion, so the last finished one stays.
    const [settled, setSettled] = useState<DetectView | null>(null)
    const start = useStartDetect()
    const query = useDetect({ poll: follow || asked })
    const detect = query.data ?? null

    if (detect?.state === "done" && detect !== settled) setSettled(detect)
    const running = detect?.state === "running"
    if (asked && !start.isPending && detect && !running) setAsked(false)

    const { mutate } = start
    const check = useCallback((again: boolean) => {
        setAsked(true)
        mutate(again, { onError: () => setAsked(false) })
    }, [mutate])

    // Without the check the ports can still be picked by hand.
    const rows = useNetworkInterfaces(!detect && (query.isError || start.isError))
    const ports = detect?.ports ?? (rows.data ? plainPorts(rows.data) : [])

    const known = !!detect || !!rows.data
    const { refetch } = rows
    const readAgain = useCallback(() => {
        check(true)
        void refetch()
    }, [check, refetch])

    return {
        detect,
        settled,
        ports,
        reading: { known, failed: !known && rows.errorUpdateCount > 0, busy: start.isPending || rows.isFetching, again: readAgain },
        /** A search somebody waits for, not the check of one joined network. */
        looking: start.isPending || (asked && running),
        running,
        error: start.error ?? (detect ? null : query.error),
        /** The router doesn't answer right now. */
        lost: query.isError && !!detect,
        ready: !!detect || query.isError || start.isError,
        check,
    }
}

export type Detection = ReturnType<typeof useDetection>
