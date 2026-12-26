import { Link } from "react-router"
import { useTranslation } from "react-i18next"
import { TriangleAlert, WifiOff } from "lucide-react"
import { Loaded } from "@/components/motion"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { EmptyState } from "@/components/ui/empty-state"
import { Skeleton } from "@/components/ui/skeleton"
import { WifiCardsCard, WifiLinesCard } from "@/components/network/wifi-cards"
import { WifiClientsCard } from "@/components/network/wifi-clients-card"
import { WifiHomeCard } from "@/components/network/wifi-home-card"
import { WifiNetworksCard } from "@/components/network/wifi-networks-card"
import { Section, TEXT_ACTION } from "@/components/router/parts"
import { RouterFrame, type RouterData } from "@/components/router/router-frame"
import { describeRadioTradeoff } from "@/lib/api/network"
import { useMode, useNetworkOverview } from "@/lib/queries"
import { useLAN, useRadios, useWifiNetworks } from "@/lib/queries/use-network"
import { homeRadio } from "@/lib/wifi"

export default function WIFIPage() {
    const { t } = useTranslation("layout")
    return (
        <RouterFrame title={t("nav.wifi")}>
            {(data) => <Air data={data} />}
        </RouterFrame>
    )
}

function Air({ data: { interfaces } }: { data: RouterData }) {
    const { t } = useTranslation("router")
    const { mode } = useMode()
    const radios = useRadios()
    const lan = useLAN()
    const overview = useNetworkOverview()
    const added = useWifiNetworks()

    if (radios.isLoading || lan.isLoading) return <Loaded ready={false} skeleton={<Skeleton className="h-96 w-full" />} />
    if (!radios.data) {
        return (
            <Alert variant="warning">
                <TriangleAlert className="h-4 w-4" />
                <AlertDescription>{t("wifi.readError")} {radios.error?.message}</AlertDescription>
            </Alert>
        )
    }

    const list = radios.data
    if (list.length === 0) return <EmptyState icon={WifiOff} title={t("wifi.noCard")} description={t("wifi.noCardHint")} />

    const main = homeRadio(list)
    const lines = list.filter((r) => r.mode === "station")
    const here = list.filter((r) => r.phy)
    const lineHere = here.some((r) => r.mode === "station")
    const assignable = interfaces.filter((i) => i.assignable).length
    const note = here.map((r) => describeRadioTradeoff(r, assignable, here.length)).find(Boolean)
    return (
        <Loaded ready className="space-y-6">
            {main
                ? <WifiHomeCard key={main.key} radio={main} radios={list} interfaces={interfaces} homeOn={lan.data?.enabled ?? false} devices={overview.data?.home?.wifi} mode={mode} />
                : (
                    <Section title={t("wifi.noHome")}>
                        <p className="text-sm text-text-secondary">
                            {t(here.some((r) => r.supports_ap && !r.interface_id) ? "wifi.notReady" : lineHere ? "wifi.noHomeLine" : here.length > 0 ? "wifi.noHomeCard" : "wifi.noCardHint")}{" "}
                            {lineHere && <Link to="/wan" className={TEXT_ACTION}>{t("wifi.openWan")}</Link>}
                        </p>
                    </Section>
                )}
            {/* Easy doesn't offer more networks, but never hides one that is there */}
            {main && (mode === "advanced" || !!added.data?.length) && <WifiNetworksCard radios={list} interfaces={interfaces} />}
            {main?.config?.enabled && mode === "advanced" && <WifiClientsCard />}
            {lines.length > 0 && <WifiLinesCard radios={lines} interfaces={interfaces} />}
            {mode === "advanced" && <WifiCardsCard radios={list} interfaces={interfaces} main={main} note={note} />}
        </Loaded>
    )
}
