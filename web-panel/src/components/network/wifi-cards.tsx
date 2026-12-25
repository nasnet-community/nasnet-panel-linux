import { useState } from "react"
import type { TFunction } from "i18next"
import { useTranslation } from "react-i18next"
import { Swap } from "@/components/motion"
import { Button } from "@/components/ui/button"
import { WifiDialog } from "@/components/network/wifi-dialog"
import { WifiJoinDialog } from "@/components/network/wifi-join-dialog"
import { leaveNetwork } from "@/components/network/wifi-changes"
import { ChangeDialog } from "@/components/router/change-flow"
import { Section, Status, TextAction, type Tone } from "@/components/router/parts"
import { cn } from "@/lib/utils"
import { bandLabel, bandsOf, wifiWhy } from "@/lib/wifi"
import { portTitle } from "@/lib/router-ports"
import type { NetworkInterfaceView, RadioView, WifiLive } from "@/lib/types/network"

/** Internet lines that come in over Wi-Fi, and the network each one joined. */
export function WifiLinesCard({ radios, interfaces }: { radios: RadioView[]; interfaces: NetworkInterfaceView[] }) {
    const { t } = useTranslation("router")
    const [joining, setJoining] = useState<string | null>(null)
    const [leaving, setLeaving] = useState<string | null>(null)
    const byKey = (key: string | null) => radios.find((r) => r.key === key)
    const join = byKey(joining)
    const leave = byKey(leaving)
    return (
        <Section title={t("wifi.lines")} lead={t("wifi.linesLead")}>
            <ul className="divide-y divide-border-subtle border-t border-border-subtle">
                {radios.map((r) => {
                    const line = interfaces.find((i) => i.id === r.interface_id)
                    const name = line ? portTitle(line) : r.if_name
                    // chosen is saved, what the card is on comes from the router
                    const chosen = r.config?.enabled && r.config.ssid
                    return (
                        <li key={r.key} className="flex min-h-16 flex-wrap items-center gap-x-4 gap-y-2 py-2.5">
                            <div className={cn("min-w-0 flex-1", chosen && LONG.includes(r.live.state) && "max-md:basis-full")}>
                                <p className="font-medium"><bdi>{name}</bdi></p>
                                {chosen && r.live.state === "failed"
                                    ? <Status tone="down" word={t("wifi.notConnected")}>{wifiWhy(r)}</Status>
                                    : <p className="text-sm text-text-secondary"><Swap on={chosen ? r.live.state + (r.live.network || chosen) : ""}>{chosen ? lineSays(r.live, chosen, t) : t("wifi.notJoined")}</Swap></p>}
                            </div>
                            {chosen && <TextAction onClick={() => setLeaving(r.key)}>{t("wifi.leave")}</TextAction>}
                            {r.phy && <Button variant="outline" size="sm" className="max-md:h-11" onClick={() => setJoining(r.key)}>{t("wifi.choose")}</Button>}
                        </li>
                    )
                })}
            </ul>
            {join && <WifiJoinDialog radio={join} onClose={() => setJoining(null)} />}
            {leave && <LeaveDialog radio={leave} onClose={() => setLeaving(null)} />}
        </Section>
    )
}

/** What these say needs the whole width of a phone. */
const LONG: WifiLive["state"][] = ["failed", "unknown"]

function lineSays(live: WifiLive, chosen: string, t: TFunction<"router">): string {
    if (live.state === "on") return t("wifi.joinedTo", { ssid: live.network || chosen })
    return t(live.state === "starting" ? "wifi.joining" : live.state === "off" ? "wifi.notJoined" : "wifi.lineUnknown", { ssid: chosen })
}

function LeaveDialog({ radio, onClose }: { radio: RadioView; onClose: () => void }) {
    // fixed while it is open: the network is gone from the list before the person kept it
    const [change] = useState(() => leaveNetwork(radio))
    return <ChangeDialog change={change} onClose={onClose} />
}

/** The states a card's row says in a word of their own. */
const TONES: Partial<Record<WifiLive["state"], Tone>> = { starting: "warn", failed: "down", unknown: "idle" }

/** Every Wi-Fi card, what it does and what it could do. */
export function WifiCardsCard({ radios, interfaces, main, note }: { radios: RadioView[]; interfaces: NetworkInterfaceView[]; main?: RadioView; note?: string }) {
    const { t } = useTranslation("router")
    const [open, setOpen] = useState<string | null>(null)
    const shown = radios.find((r) => r.key === open)

    // the cards above say why for the home Wi-Fi and for the lines
    const alone = (r: RadioView) => r.live.state === "failed" && r.mode === "ap" && r.config?.ssid !== main?.config?.ssid
    const does = (r: RadioView) => {
        const on = r.live.state === "on"
        if (!r.interface_id) return t("wifi.cardNew")
        if (r.mode === "station") return t(on ? "wifi.cardLine" : "wifi.cardForLine")
        if (r.mode === "ap" && r.config?.enabled) return t(on ? "wifi.cardMakes" : "wifi.cardFor", { name: r.config.ssid, band: bandLabel(r.config.band) })
        return t(r.sibling_role ? "wifi.cardTaken" : "wifi.cardIdle")
    }
    return (
        <Section title={t("wifi.cards")} lead={note}>
            <ul className={note ? "divide-y divide-border-subtle border-t border-border-subtle" : "divide-y divide-border-subtle"}>
                {radios.map((r) => (
                    <li key={r.key || r.phy} className="flex min-h-16 items-center gap-4 py-2.5 text-sm">
                        <span className="w-20 shrink-0">
                            <span className="block truncate font-mono text-xs" dir="ltr">{r.if_name || r.phy}</span>
                            {r.if_name && r.phy && <span className="block font-mono text-xs text-text-secondary" dir="ltr">{r.phy}</span>}
                        </span>
                        <div className="min-w-0 flex-1">
                            <p className="font-medium">{does(r)}</p>
                            {TONES[r.live.state] && <Status tone={TONES[r.live.state]!} word={t(r.mode === "station" && r.live.state === "failed" ? "wifi.notConnected" : `wifi.word.${r.live.state}`)}>{alone(r) && wifiWhy(r)}</Status>}
                            {r.phy && <p className="text-text-secondary">
                                {t(r.supports_ap && r.supports_sta ? "wifi.canBoth" : r.supports_ap ? "wifi.canMake" : "wifi.canJoin", { bands: bandsOf(r).map((b) => bandLabel(b)).join(t("lines.comma")) })}
                                {r.supports_ap && <> {t(r.sae_supported ? "wifi.wpa3" : "wifi.wpa2")}</>}
                            </p>}
                        </div>
                        {r.mode === "ap" && r !== main && !r.config?.follows_id && (
                            <TextAction aria-label={t("lines.changeName", { name: r.if_name })} onClick={() => setOpen(r.key)}>{t("lines.change")}</TextAction>
                        )}
                    </li>
                ))}
            </ul>
            {shown && <WifiDialog key={shown.key} radio={shown} interfaces={interfaces} onClose={() => setOpen(null)} />}
        </Section>
    )
}
