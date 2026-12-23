import { useCallback } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { Reveal } from "@/components/motion"
import { ArmedChangeBar } from "@/components/network/armed-change-bar"
import { useNetworkState } from "@/lib/queries/use-network"
import { isDomesticSlot } from "@/lib/network-labels"
import { queryKeys } from "@/lib/queries/keys"
import type { NetworkState } from "@/lib/types/network"

/** Where the panel also answers, for keeping a change that moved it. */
export function altOriginOf(state: NetworkState | undefined): string {
    const line = state?.uplinks?.find((u) => isDomesticSlot(u.slot))
    const addr = line?.addrs?.[0]?.split("/")[0]
    return addr ? `${window.location.protocol}//${addr}:${window.location.port}` : ""
}

/** The undo bar, while a change waits to be kept. */
export function PendingChange({ held = false }: { held?: boolean }) {
    const qc = useQueryClient()
    const { data: state, dataUpdatedAt } = useNetworkState()
    const refresh = useCallback(() => void qc.invalidateQueries({ queryKey: queryKeys.network }), [qc])
    return (
        <Reveal open={!!state?.pending_plan_id && !held}>{state && (
            <ArmedChangeBar
                key={state.pending_plan_id}
                planId={state.pending_plan_id}
                seconds={state.confirm_seconds_left}
                deadlineUnix={state.confirm_deadline_unix}
                answeredAt={dataUpdatedAt}
                working={state.last_apply_phase === "planned" && state.last_apply_id === state.pending_plan_id}
                altOrigin={altOriginOf(state)}
                onSettled={refresh}
            />
        )}</Reveal>
    )
}
