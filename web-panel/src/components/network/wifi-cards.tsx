import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Swap } from "@/components/motion"
import { Button } from "@/components/ui/button"
import { WifiDialog } from "@/components/network/wifi-dialog"
import { WifiJoinDialog } from "@/components/network/wifi-join-dialog"
import { leaveNetwork } from "@/components/network/wifi-changes"
import { ChangeDialog } from "@/components/router/change-flow"
import { Section, TextAction } from "@/components/router/parts"
import { bandLabel, bandsOf } from "@/lib/wifi"
import { portTitle } from "@/lib/router-ports"
import type { NetworkInterfaceView, RadioView } from "@/lib/types/network"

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
                    const joined = r.config?.enabled && r.config.ssid
                    return (
                        <li key={r.phy} className="flex min-h-16 flex-wrap items-center gap-x-4 gap-y-2 py-2.5">
                            <div className="min-w-0 flex-1">
                                <p className="font-medium"><bdi>{name}</bdi></p>
                                <p className="text-sm text-text-secondary"><Swap on={joined || ""}>{joined ? t("wifi.joinedTo", { ssid: joined }) : t("wifi.notJoined")}</Swap></p>
                            </div>
                            {joined && <TextAction onClick={() => setLeaving(r.key)}>{t("wifi.leave")}</TextAction>}
                            <Button variant="outline" size="sm" className="max-md:h-11" onClick={() => setJoining(r.key)}>{t("wifi.choose")}</Button>
                        </li>
                    )
                })}
            </ul>
            {join && <WifiJoinDialog radio={join} onClose={() => setJoining(null)} />}
            {leave && <LeaveDialog radio={leave} onClose={() => setLeaving(null)} />}
        </Section>
    )
}

function LeaveDialog({ radio, onClose }: { radio: RadioView; onClose: () => void }) {
    // fixed while it is open: the network is gone from the list before the person kept it
    const [change] = useState(() => leaveNetwork(radio))
    return <ChangeDialog change={change} onClose={onClose} />
}

/** Every Wi-Fi card, what it does and what it could do. */
export function WifiCardsCard({ radios, interfaces, main, note }: { radios: RadioView[]; interfaces: NetworkInterfaceView[]; main?: RadioView; note?: string }) {
    const { t } = useTranslation("router")
    const [open, setOpen] = useState<string | null>(null)
    const shown = radios.find((r) => r.key === open)

    const does = (r: RadioView) => {
        if (r.mode === "station") return t("wifi.cardLine")
        if (r.mode === "ap" && r.config?.enabled) return t("wifi.cardMakes", { name: r.config.ssid, band: bandLabel(r.config.band) })
        return t(r.sibling_role ? "wifi.cardTaken" : "wifi.cardIdle")
    }
    return (
        <Section title={t("wifi.cards")} lead={note}>
            <ul className={note ? "divide-y divide-border-subtle border-t border-border-subtle" : "divide-y divide-border-subtle"}>
                {radios.map((r) => (
                    <li key={r.phy} className="flex min-h-16 items-center gap-4 py-2.5 text-sm">
                        <span className="w-20 shrink-0">
                            <span className="block truncate font-mono text-xs" dir="ltr">{r.if_name || r.phy}</span>
                            {r.if_name && <span className="block font-mono text-xs text-text-secondary" dir="ltr">{r.phy}</span>}
                        </span>
                        <div className="min-w-0 flex-1">
                            <p className="font-medium">{does(r)}</p>
                            <p className="text-text-secondary">
                                {t(r.supports_ap && r.supports_sta ? "wifi.canBoth" : r.supports_ap ? "wifi.canMake" : "wifi.canJoin", { bands: bandsOf(r).map((b) => bandLabel(b)).join(t("lines.comma")) })}
                                {r.supports_ap && <> {t(r.sae_supported ? "wifi.wpa3" : "wifi.wpa2")}</>}
                            </p>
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
