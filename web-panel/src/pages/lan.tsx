import { useEffect, useRef } from "react"
import { useLocation } from "react-router"
import { useTranslation } from "react-i18next"
import { TriangleAlert } from "lucide-react"
import { Loaded, Reveal } from "@/components/motion"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Skeleton } from "@/components/ui/skeleton"
import { ClassificationLadder } from "@/components/network/classification-ladder"
import { DevicesCard } from "@/components/network/devices-card"
import { ForwardsCard } from "@/components/network/forwards-card"
import { HomeNetworkCard } from "@/components/network/home-network-card"
import { UpstreamMappingCard } from "@/components/network/upstream-mapping-card"
import { Section } from "@/components/router/parts"
import { RouterFrame, type RouterData } from "@/components/router/router-frame"
import { useMode } from "@/lib/queries"
import { useLAN } from "@/lib/queries/use-network"
import { lineNames } from "@/lib/line-names"

export default function LANPage() {
    const { t } = useTranslation("layout")
    return (
        <RouterFrame title={t("nav.lan")}>
            {(data) => <Home data={data} />}
        </RouterFrame>
    )
}

function Home({ data: { state, interfaces } }: { data: RouterData }) {
    const { t } = useTranslation("router")
    const { mode } = useMode()
    const full = mode === "advanced"
    const lan = useLAN()

    if (lan.isLoading) return <Loaded ready={false} skeleton={<Skeleton className="h-96 w-full" />} />
    const home = lan.data
    if (!home) return <Warning>{t("lan.readError")} {lan.error?.message}</Warning>

    const domestic = lineNames(state, "domestic")
    const card = <HomeNetworkCard lan={home} mode={mode} line={domestic} />
    const forwards = <Forwards><ForwardsCard interfaces={interfaces} mode={mode} home={home.cidr} /></Forwards>
    const sorting = full && (
        <Section title={t("ladder.title")} lead={t("ladder.lead")}>
            <ClassificationLadder
                geoipPrefixes={home.geoip_prefixes}
                domainLayer={home.domain_layer}
                rangesFetchedAt={home.ranges_fetched_at ?? null}
                domesticLabel={domestic}
                foreignLabel={lineNames(state, "secondary")}
            />
        </Section>
    )
    const mapping = full && <UpstreamMappingCard interfaces={interfaces} />
    return (
        <Loaded ready className="space-y-6">
            <Reveal open={home.enabled && !home.resolver_ready}><Warning>{t("lan.noService")}</Warning></Reveal>
            <Reveal open={home.enabled && home.resolver_ready && !home.resolver_running}><Warning>{t("lan.serviceDown")}</Warning></Reveal>
            <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
                <div className="grid gap-6 max-lg:contents">
                    {home.enabled ? <DevicesCard mode={mode} /> : card}
                    {mapping && <div className="max-lg:order-last">{mapping}</div>}
                </div>
                <div className="grid gap-6 max-lg:contents">
                    {home.enabled && card}
                    {forwards}
                    {sorting}
                </div>
            </div>
        </Loaded>
    )
}

function Warning({ children }: { children: React.ReactNode }) {
    return (
        <Alert variant="warning">
            <TriangleAlert className="h-4 w-4" />
            <AlertDescription>{children}</AlertDescription>
        </Alert>
    )
}

/** Port forwards, where /lan#forwards lands. */
function Forwards({ children }: { children: React.ReactNode }) {
    const ref = useRef<HTMLDivElement>(null)
    const { hash, key } = useLocation()
    useEffect(() => {
        if (hash === "#forwards") ref.current?.scrollIntoView({ block: "start" })
    }, [hash, key])
    return <div id="forwards" ref={ref} className="scroll-mt-6">{children}</div>
}
