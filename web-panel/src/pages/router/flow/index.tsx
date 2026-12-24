import { useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { Download, Network, TriangleAlert } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { EmptyState } from "@/components/ui/empty-state"
import { Label } from "@/components/ui/label"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { FlowConnsTable } from "@/components/flow/flow-conns-table"
import { FlowDetailPanel } from "@/components/flow/flow-detail-panel"
import { FlowGraph } from "@/components/flow/flow-graph"
import { FlowTimeline } from "@/components/flow/flow-timeline"
import { MismatchStrip } from "@/components/flow/mismatch-strip"
import { withPeopleAway } from "@/components/flow/people-away"
import { TraceBar } from "@/components/flow/trace-bar"
import { exportDebugBundle } from "@/components/flow/flow-export"
import { useRates } from "@/components/flow/use-rates"
import { useFlowConns, useFlowEvents, useFlowGraph } from "@/lib/queries/use-flow"
import { useHomeVPN } from "@/lib/queries/use-home-vpn"
import { usePageTitle } from "@/hooks/use-page-title"
import type { TraceView } from "@/lib/types/flow"

const DNS_OVERLAY_KEY = "flow-dns-overlay"

export default function TrafficFlowPage() {
    const { t } = useTranslation("router")
    usePageTitle(t("flow.title"))
    const flow = useFlowGraph()
    const conns = useFlowConns()
    const events = useFlowEvents()
    const rates = useRates(flow.data)
    const homeVPN = useHomeVPN({ poll: true })
    const graph = useMemo(() => flow.data && withPeopleAway(flow.data, homeVPN.data), [flow.data, homeVPN.data])

    const [selected, setSelected] = useState<string | null>(null)
    const [trace, setTrace] = useState<TraceView | null>(null)
    const [showDNS, setShowDNS] = useState(
        () => localStorage.getItem(DNS_OVERLAY_KEY) === "true",
    )

    const selectedNode = useMemo(
        () => graph?.nodes.find((n) => n.id === selected) ?? null,
        [graph, selected],
    )
    const selectedMismatches = useMemo(
        () => (flow.data?.mismatches ?? []).filter((m) => m.node_id === selected),
        [flow.data, selected],
    )

    function toggleDNS(on: boolean) {
        setShowDNS(on)
        localStorage.setItem(DNS_OVERLAY_KEY, String(on))
    }

    // Router mode off 404s every route. Any other error is a real failure, and
    // this is the page you open to diagnose one.
    if (flow.isError) {
        const status = (flow.error as { status?: number } | null)?.status
        return status === 404 ? (
            <EmptyState
                icon={Network}
                title={t("page.modeOffTitle")}
                description={t("flow.modeOffDescription")}
            />
        ) : (
            <EmptyState
                icon={TriangleAlert}
                title={t("flow.loadError")}
                description={flow.error?.message ?? t("flow.loadErrorFallback")}
            />
        )
    }

    if (flow.isLoading) {
        return (
            <div className="w-full space-y-4">
                <Skeleton className="h-10 w-full max-w-md" />
                <Skeleton className="h-[420px] w-full" />
                <Skeleton className="h-40 w-full" />
            </div>
        )
    }

    return (
        <div className="w-full space-y-4">
            <h1 className="sr-only">{t("flow.title")}</h1>

            <div className="flex items-center justify-end gap-4">
                <div className="flex items-center gap-2">
                    <Switch id="dns-overlay" checked={showDNS} onCheckedChange={toggleDNS} />
                    <Label htmlFor="dns-overlay" className="text-xs text-muted-foreground">
                        {t("flow.dnsOverlay")}
                    </Label>
                </div>
                <Button
                    variant="outline"
                    onClick={() =>
                        exportDebugBundle({
                            flow: flow.data ?? null,
                            conns: conns.data ?? null,
                            events: events.data ?? null,
                            trace,
                        })
                    }
                >
                    <Download className="me-1.5 h-4 w-4" />
                    {t("flow.export")}
                </Button>
            </div>

            <Card>
                <CardContent className="space-y-4">
                    {flow.data && (
                        <MismatchStrip mismatches={flow.data.mismatches} onPick={setSelected} />
                    )}
                    <TraceBar onResult={setTrace} onClear={() => setTrace(null)} />

                    {graph && (
                        <FlowGraph
                            flow={graph}
                            rates={rates}
                            selected={selected}
                            onSelect={setSelected}
                            trace={trace}
                            showDNS={showDNS}
                        />
                    )}

                    <FlowTimeline events={events.data ?? []} />
                </CardContent>
            </Card>

            <FlowConnsTable view={conns.data ?? null} loading={conns.isLoading} />

            <FlowDetailPanel
                node={selectedNode}
                mismatches={selectedMismatches}
                onClose={() => setSelected(null)}
            />
        </div>
    )
}
