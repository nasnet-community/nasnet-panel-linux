import { useCallback, useMemo, useRef, useState, type ReactNode } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { useTranslation } from "react-i18next"
import { Network } from "lucide-react"
import { EmptyState } from "@/components/ui/empty-state"
import { Skeleton } from "@/components/ui/skeleton"
import { useEventListener } from "@/components/providers/events-provider"
import { Loaded } from "@/components/motion"
import { FrameContext } from "@/components/router/frame-context"
import { PendingChange, altOriginOf } from "@/components/router/pending-change"
import { ApiError } from "@/lib/api"
import { useNetworkInterfaces, useNetworkState } from "@/lib/queries/use-network"
import { queryKeys } from "@/lib/queries/keys"
import type { NetworkInterfaceView, NetworkState } from "@/lib/types/network"

const NETWORK_EVENTS = new Set([
    "interface.added",
    "interface.removed",
    "interface.link_changed",
    "wan.up",
    "wan.down",
    "wan.failover",
    "wan.failover_lost",
    "wan.failover_restored",
    "wan.force_state",
    "wan.apply_rolled_back",
    "wan.lease_warning",
    "vpn.nasnet",
    "vpn.up",
    "vpn.down",
    "vpn.degraded",
    "vpn.pool_changed",
    "vpn.tunnel_rehomed",
    "wan.applied",
    "wan.gateway_changed",
    "portmap.acquired",
    "portmap.lost",
    "portmap.denied",
    "portmap.outside_changed",
])

export interface RouterData {
    state: NetworkState | undefined
    interfaces: NetworkInterfaceView[]
    /** A change waits to be kept, so the next one must wait too. */
    armed: boolean
    refresh: () => void
}

interface Props {
    title: string
    children: (data: RouterData) => ReactNode
}

/** What WAN, LAN, WIFI and VPN share: live refresh, the undo bar, and the answer when there is no router. */
export function RouterFrame({ title, children }: Props) {
    const { t } = useTranslation("router")
    const qc = useQueryClient()
    const state = useNetworkState()
    const interfaces = useNetworkInterfaces()
    const [held, setHeld] = useState(0)
    const debounce = useRef<ReturnType<typeof setTimeout> | null>(null)

    const refresh = useCallback(() => {
        void qc.invalidateQueries({ queryKey: queryKeys.network })
    }, [qc])

    // Debounced so a burst of link events is one refetch.
    useEventListener(useCallback((type) => {
        if (!NETWORK_EVENTS.has(type)) return
        if (debounce.current) clearTimeout(debounce.current)
        debounce.current = setTimeout(refresh, 400)
    }, [refresh]))

    const altOrigin = altOriginOf(state.data)

    const armed = !!state.data?.pending_plan_id
    const frame = useMemo(() => ({
        altOrigin,
        armed,
        hold: () => {
            setHeld((n) => n + 1)
            return () => setHeld((n) => n - 1)
        },
    }), [altOrigin, armed])

    // Without router mode every route is a 404.
    if (state.isError && !state.data) {
        const off = state.error instanceof ApiError && state.error.status === 404
        return (
            <EmptyState
                icon={Network}
                title={off ? t("page.modeOffTitle") : t("page.unreachableTitle")}
                description={off ? t("page.modeOffDescription") : t("page.unreachableDescription")}
            />
        )
    }

    if (state.isLoading || interfaces.isLoading) {
        return (
            <FrameContext value={frame}>
                <Loaded ready={false} className="space-y-6" skeleton={<><Skeleton className="h-28 w-full" /><Skeleton className="h-64 w-full" /></>} />
            </FrameContext>
        )
    }

    return (
        <FrameContext value={frame}>
        <Loaded ready className="w-full space-y-6">
            <h1 className="sr-only">{title}</h1>
            <PendingChange held={held > 0} />
            {children({ state: state.data, interfaces: interfaces.data ?? [], armed, refresh })}
        </Loaded>
        </FrameContext>
    )
}
