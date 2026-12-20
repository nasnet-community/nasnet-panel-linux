import { useCallback, useMemo, useRef, useState, type ReactNode } from "react"
import { useSearchParams } from "react-router"
import { useTranslation } from "react-i18next"
import { Info, Network, TriangleAlert } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Card, CardContent } from "@/components/ui/card"
import { EmptyState } from "@/components/ui/empty-state"
import { Skeleton } from "@/components/ui/skeleton"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { WANConfigSheet, type WANEditorTarget } from "@/components/router/wan-config-sheet"
import { ApiError } from "@/lib/api"
import { HealthStrip } from "@/components/router/health-strip"
import { LanTab } from "@/pages/router/lan-tab"
import { PortForwardsTab } from "@/pages/router/port-forwards-tab"
import { VpnTab } from "@/pages/router/vpn-tab"
import { WifiTab } from "@/pages/router/wifi-tab"
import { useEventListener } from "@/components/providers/events-provider"
import { ApplyDialog } from "@/components/network/apply-dialog"
import { ArmedChangeBar } from "@/components/network/armed-change-bar"
import {
    buildAssignRequest,
    InterfaceTable,
    type RoleChoice,
} from "@/components/network/interface-table"
import {
    useApplyNetworkChange,
    useLAN,
    useNetworkInterfaces,
    useNetworkState,
    usePlanNetworkChange,
    useRadios,
} from "@/lib/queries/use-network"
import { isDomesticSlot, missingRoleHint, uncoveredWarnings } from "@/lib/network-labels"
import { queryKeys } from "@/lib/queries/keys"
import { useQueryClient } from "@tanstack/react-query"
import type { AssignRoleRequest, NetworkInterfaceView } from "@/lib/types/network"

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
])


/** A live figure or state dot next to a tab label, so closed tabs still tell. */
function TabMeta({ children }: { children: ReactNode }) {
    return (
        <span className="text-text-tertiary group-data-[state=active]:text-text-secondary text-xs tabular-nums transition-colors">
            {children}
        </span>
    )
}

function PageSkeleton() {
    return (
        <div className="space-y-6">
            <Skeleton className="h-16 w-full max-w-lg" />
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                {[0, 1, 2, 3].map((i) => (
                    <Skeleton key={i} className="h-28 w-full" />
                ))}
            </div>
            <Skeleton className="h-64 w-full" />
        </div>
    )
}

const ROUTER_TABS = ["ports", "lan", "wifi", "vpn", "forwards"] as const
type RouterTab = typeof ROUTER_TABS[number]

export default function NetworkPage() {
    const { t } = useTranslation("router")
    const qc = useQueryClient()
    // The tab lives in the URL so ⌘K entries and shared links land on it.
    const [searchParams, setSearchParams] = useSearchParams()
    const rawTab = searchParams.get("tab")
    const tab: RouterTab = (ROUTER_TABS as readonly string[]).includes(rawTab ?? "") ? rawTab as RouterTab : "ports"
    const setTab = (value: string) => setSearchParams((prev) => {
        const next = new URLSearchParams(prev)
        next.set("tab", value)
        return next
    }, { replace: true })
    const state = useNetworkState()
    const interfaces = useNetworkInterfaces()
    const plan = usePlanNetworkChange()
    const apply = useApplyNetworkChange()
    // Fetched here so the tab labels can carry live meta; the tabs share the cache.
    const lan = useLAN()
    const radios = useRadios()

    const [wanTarget, setWANTarget] = useState<WANEditorTarget | null>(null)
    const [dialogOpen, setDialogOpen] = useState(false)
    const [pending, setPending] = useState<AssignRoleRequest | null>(null)
    const debounce = useRef<ReturnType<typeof setTimeout> | null>(null)

    const refresh = useCallback(() => {
        void qc.invalidateQueries({ queryKey: queryKeys.network })
    }, [qc])

    // Debounced so a burst of link events is one refetch.
    useEventListener(
        useCallback(
            (type: string) => {
                if (!NETWORK_EVENTS.has(type)) return
                if (debounce.current) clearTimeout(debounce.current)
                debounce.current = setTimeout(refresh, 400)
            },
            [refresh],
        ) as never,
    )

    const altOrigin = useMemo(() => {
        const lan = state.data?.uplinks?.find((u) => isDomesticSlot(u.slot))
        const addr = lan?.addrs?.[0]?.split("/")[0]
        return addr ? `${window.location.protocol}//${addr}:${window.location.port}` : ""
    }, [state.data])


    // Router mode off 404s every route, so an error means "hide the section".
    if (state.isError && !state.data && !wanTarget) {
        return (
            <EmptyState
                icon={Network}
                title={state.error instanceof ApiError && state.error.status === 404 ? t("page.modeOffTitle") : t("page.unreachableTitle")}
                description={state.error instanceof ApiError && state.error.status === 404 ? t("page.modeOffDescription") : t("page.unreachableDescription")}
            />
        )
    }

    if (state.isLoading || interfaces.isLoading) {
        return <PageSkeleton />
    }

    function onAssign(iface: NetworkInterfaceView, choice: RoleChoice) {
        const req = buildAssignRequest(interfaces.data ?? [], iface, choice)
        if (req.role === "wan" && !iface.source.startsWith("wwan_") && iface.wan?.method !== "rawip") {
            setWANTarget({ iface, request: req })
            return
        }
        setPending(req)
        plan.mutate(req)
        setDialogOpen(true)
    }

    const rows = interfaces.data ?? []
    const uplinkCount = state.data?.uplinks?.length ?? 0
    const setupPending = !!state.data && !state.data.takeover_done
    const armed = !!state.data?.pending_plan_id
    const configureWAN = (iface: NetworkInterfaceView) => {
        if (armed || apply.isPending || !iface.present || iface.source.startsWith("wwan_") || iface.wan?.method === "rawip") return
        setWANTarget({ iface, request: { interface_id: iface.id, role: "wan", slot: iface.slot } })
    }
    const warnings = uncoveredWarnings(state.data?.warnings)
    const roleHint = missingRoleHint(rows)

    return (
        <div className="w-full space-y-6">
            <h1 className="sr-only">{t("page.title")}</h1>

            {armed && state.data && !wanTarget && (
                <ArmedChangeBar
                    planId={state.data.pending_plan_id}
                    deadlineUnix={state.data.confirm_deadline_unix}
                    altOrigin={altOrigin}
                    onSettled={refresh}
                />
            )}

            {setupPending && (
                <Alert variant="info">
                    <Info className="h-4 w-4" />
                    <AlertTitle>{t("page.finishSetupTitle")}</AlertTitle>
                    <AlertDescription className="text-text-secondary">
                        {t("page.finishSetupDescription")}
                    </AlertDescription>
                </Alert>
            )}

            {/* One advisory at a time: during setup the empty bays say this already. */}
            {!setupPending && uplinkCount < 2 && (
                <Alert variant="warning">
                    <TriangleAlert className="h-4 w-4" />
                    <AlertDescription>
                        {uplinkCount === 0
                            ? t("page.noUplink")
                            : t("page.oneUplink")}
                    </AlertDescription>
                </Alert>
            )}

            {warnings.map((w) => (
                <Alert key={w} variant="warning">
                    <TriangleAlert className="h-4 w-4" />
                    <AlertDescription>{w}</AlertDescription>
                </Alert>
            ))}

            {/* First thing an operator checks; lives above the tabs. */}
            {!setupPending && uplinkCount > 0 && <HealthStrip interfaces={rows} onConfigure={armed ? undefined : configureWAN} />}

            <Tabs value={tab} onValueChange={setTab} className="space-y-6">
                <TabsList variant="line">
                    <TabsTrigger value="ports">
                        {t("page.tabs.ports")}
                    </TabsTrigger>
                    <TabsTrigger value="lan">
                        {t("page.tabs.lan")}
                        {lan.data && !lan.data.enabled && (
                            <TabMeta>
                                <span className="text-status-warning">{t("page.off")}</span>
                            </TabMeta>
                        )}
                    </TabsTrigger>
                    <TabsTrigger value="wifi">
                        {t("page.tabs.wifi")}
                        {(radios.data?.length ?? 0) > 0 &&
                            !radios.data!.some((r) => r.config?.enabled) && (
                                <TabMeta>
                                    <span className="text-status-warning">{t("page.off")}</span>
                                </TabMeta>
                            )}
                    </TabsTrigger>
                    <TabsTrigger value="vpn">
                        {t("page.tabs.vpn")}
                    </TabsTrigger>
                    <TabsTrigger value="forwards">
                        {t("page.tabs.forwards")}
                    </TabsTrigger>
                </TabsList>

                <TabsContent value="ports" className="mt-0">
                    <Card>
                        <CardContent className="space-y-3">
                            <InterfaceTable
                                interfaces={rows}
                                onAssign={onAssign}
                                onConfigure={configureWAN}
                                disabled={apply.isPending || armed}
                                uplinks={state.data?.uplinks}
                            />
                            {roleHint && <p className="text-muted-foreground text-sm">{roleHint}</p>}
                        </CardContent>
                    </Card>
                </TabsContent>

                <TabsContent value="lan" className="mt-0">
                    <LanTab state={state.data} armed={armed} onApplied={refresh} />
                </TabsContent>

                <TabsContent value="wifi" className="mt-0">
                    <WifiTab armed={armed} onApplied={refresh} />
                </TabsContent>

                <TabsContent value="vpn" className="mt-0">
                    <VpnTab armed={armed} onApplied={refresh} />
                </TabsContent>

                <TabsContent value="forwards" className="mt-0">
                    <PortForwardsTab state={state.data} interfaces={rows} />
                </TabsContent>
            </Tabs>

            {wanTarget && <WANConfigSheet target={wanTarget} live={state.data?.uplinks.find((u) => u.if_name === wanTarget.iface.if_name)} onClose={() => { setWANTarget(null); refresh() }} />}
            <ApplyDialog
                open={dialogOpen}
                onOpenChange={setDialogOpen}
                plan={plan.data ?? null}
                planning={plan.isPending}
                planError={plan.error?.message ?? null}
                applied={apply.data ?? null}
                applyError={apply.error?.message ?? null}
                altOrigin={altOrigin}
                onApply={(confirmed) => pending && apply.mutate({ ...pending, confirmed })}
                onDone={() => {
                    plan.reset()
                    apply.reset()
                    setPending(null)
                    refresh()
                }}
            />
        </div>
    )
}
