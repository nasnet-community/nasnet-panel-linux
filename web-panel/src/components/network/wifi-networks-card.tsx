import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Plus, TriangleAlert } from "lucide-react"
import { Late, Rows } from "@/components/motion"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { networkSwitch } from "@/components/network/wifi-changes"
import { WifiCodeDialog } from "@/components/network/wifi-code-dialog"
import { WifiNetworkDialog } from "@/components/network/wifi-network-dialog"
import { ChangeDialog } from "@/components/router/change-flow"
import { Section, Status, TextAction, type Tone } from "@/components/router/parts"
import type { Change } from "@/components/router/use-armed-change"
import { useWifiNetworks } from "@/lib/queries/use-network"
import { linesOf } from "@/lib/router-ports"
import { bandLabel, bandsLabel, bandsOn, homeCards, noRoom, roomFor } from "@/lib/wifi"
import type { AddedWifi, NetworkInterfaceView, RadioView, WifiLive } from "@/lib/types/network"

const TONES: Partial<Record<WifiLive["state"], Tone>> = { starting: "warn", failed: "down", unknown: "idle" }

/** Networks next to the home's own, each with its own name, password and way out. */
export function WifiNetworksCard({ radios, interfaces }: { radios: RadioView[]; interfaces: NetworkInterfaceView[] }) {
    const { t } = useTranslation("router")
    const networks = useWifiNetworks()
    const [editing, setEditing] = useState<AddedWifi | "new" | null>(null)
    const [code, setCode] = useState<AddedWifi | null>(null)
    const [change, setChange] = useState<Change | null>(null)
    const list = networks.data ?? []
    const home = homeCards(radios).map((r) => r.config!.band)
    const room = roomFor(radios, list)
    const full = noRoom(room)
    const names = [...radios.flatMap((r) => (r.mode === "ap" && r.config?.ssid ? [r.config.ssid] : [])), ...list.map((n) => n.ssid)]

    const state = (n: AddedWifi) => {
        const { state: is, reason } = n.live
        if (is === "failed") return <Status tone="down" word={t("wifi.word.failed")}>{t(reason !== "no_room" ? "wifi.more.notStarted" : room.every((r) => r.most <= 1) ? "wifi.more.oneName" : "wifi.more.noRoom")}</Status>
        if (TONES[is]) return <Status tone={TONES[is]} word={t(`wifi.word.${is}`)} />
        // It asks for both bands, but one of its cards is out or full
        const missing = home.filter((b) => (n.band === "both" || n.band === b) && !n.on_air.includes(b))
        if (is === "on" && missing.length > 0) return <Status tone="warn" word={t("wifi.more.partly")}>{t("wifi.bandFailed", { band: bandLabel(missing[0]) })}</Status>
        if (n.enabled && is === "off") return <p className="text-sm text-text-secondary">{t("wifi.more.waits")}</p>
    }
    return (
        <Section
            title={t("wifi.more.title")}
            lead={t("wifi.more.lead")}
            action={<Button size="sm" className="max-md:h-11" disabled={!networks.data || !!full} aria-describedby={full ? "wifi-no-room" : undefined} onClick={() => setEditing("new")}><Plus aria-hidden />{t("wifi.more.add")}</Button>}
        >
            {networks.isLoading && <Late><Skeleton className="h-16 w-full" /></Late>}
            {networks.isError && (
                <Alert variant="warning">
                    <TriangleAlert className="h-4 w-4" />
                    <AlertDescription>{t("wifi.more.readError")} {networks.error?.message}</AlertDescription>
                </Alert>
            )}
            {list.length > 0 && (
                <Rows on={list.map((n) => n.id).join()} className="divide-y divide-border-subtle border-t border-border-subtle">
                    {list.map((n) => (
                        <li key={n.id} className="flex min-h-16 flex-wrap items-center gap-x-4 py-2.5">
                            <div className="min-w-0 flex-1 max-md:basis-full">
                                <p className="truncate font-medium"><bdi>{n.ssid}</bdi></p>
                                <p className="text-sm text-text-secondary">{[t(`wifi.route.${n.route}`), bandsLabel(bandsOn(n, home)), n.guest && t("wifi.more.forGuests"), n.hidden && t("wifi.more.hidden")].filter(Boolean).join(t("lines.comma"))}</p>
                                {state(n)}
                            </div>
                            {(n.live.state === "on" || n.live.state === "unknown") && <TextAction aria-label={t("wifi.codeFor", { name: n.ssid })} onClick={() => setCode(n)}>{t("wifi.more.code")}</TextAction>}
                            <TextAction aria-label={t("lines.changeName", { name: n.ssid })} onClick={() => setEditing(n)}>{t("lines.change")}</TextAction>
                            <Switch className="max-md:ms-auto" checked={n.enabled} aria-label={n.ssid} onCheckedChange={(on) => setChange(networkSwitch(n, on))} />
                        </li>
                    ))}
                </Rows>
            )}
            {networks.data && full && <p id="wifi-no-room" className="border-t border-border-subtle pt-4 text-sm text-text-secondary">{full}</p>}
            {networks.data && !full && list.length === 0 && <p className="border-t border-border-subtle pt-4 text-sm text-text-secondary">{t("wifi.more.none")}</p>}
            {editing && (
                <WifiNetworkDialog
                    network={editing === "new" ? null : editing} room={roomFor(radios, list, editing === "new" ? undefined : editing.id)}
                    taken={names.filter((name) => editing === "new" || name !== editing.ssid)} domestic={linesOf(interfaces, "domestic").length > 0}
                    onClose={() => setEditing(null)}
                />
            )}
            {code && <WifiCodeDialog network={code} onClose={() => setCode(null)} />}
            <ChangeDialog change={change} onClose={() => setChange(null)} />
        </Section>
    )
}
