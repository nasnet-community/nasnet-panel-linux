import { useTranslation } from "react-i18next"
import { Link } from "react-router"
import { Building, Laptop, SatelliteDish, Smartphone, Wrench } from "lucide-react"
import { PortStrip, type StripPort } from "@/components/machine"
import { Rows } from "@/components/motion"
import { portWord } from "@/components/router/port-select"
import { Section, TEXT_ACTION, TextAction } from "@/components/router/parts"
import { roleLabel } from "@/lib/network-labels"
import { useRadios } from "@/lib/queries/use-network"
import { isBeside, isRadio, kindOf, portTitle } from "@/lib/router-ports"
import { hasSpeed, speedLabel } from "@/lib/uplink-detail"
import { homeRadio } from "@/lib/wifi"
import type { UplinkHealth } from "@/lib/types/health"
import type { NetworkOverview, PanelMode } from "@/lib/types/setup"
import type { NetworkInterfaceView } from "@/lib/types/network"

interface Props {
    interfaces: NetworkInterfaceView[]
    health: UplinkHealth[]
    home?: NetworkOverview["home"]
    mode: PanelMode
    onUseForHome: (port: NetworkInterfaceView) => void
    onChange: (port: NetworkInterfaceView) => void
}

const isHome = (p: NetworkInterfaceView) => p.role === "lan" || p.role === "lan_member"

/** Every socket of this router, what is in it and what it is for. */
export function PortsCard({ interfaces, health, home, mode, onUseForHome, onChange }: Props) {
    const { t } = useTranslation("router")
    const full = mode === "advanced"
    const all = interfaces.filter((i) => i.assignable)
    // 2.4 and 5 GHz are often two cards, but one Wi-Fi. In Advanced a card that isn't part of it keeps its row.
    const homeRadios = all.filter((i) => isRadio(i) && i.present && isHome(i))
    const views = useRadios(full && homeRadios.length > 1).data
    const main = views && homeRadio(views)?.key
    const apart = (i: NetworkInterfaceView) => views?.some((r) => r.key === i.key && r.key !== main && !r.config?.follows_id)
    // The one that makes the home Wi-Fi is the one to draw.
    const radio = homeRadios.find((i) => i.key === main) ?? homeRadios[0] ?? all.find((i) => isRadio(i) && i.present)
    const cards = radio ? [radio, ...homeRadios.filter((i) => i !== radio && !apart(i))] : []
    const drawn = all.filter((i) => i.present && !isRadio(i))
    const rest = all.filter((i) => !cards.includes(i) && !drawn.includes(i) && (full || i.role !== "unassigned"))

    const health4 = (p: NetworkInterfaceView) => health.find((h) => h.if_name === p.if_name)
    const lineIs = (p: NetworkInterfaceView) => {
        const verdict = health4(p)?.verdict
        if (!verdict) return p.healthy ? "live" as const : "checking" as const
        return ["up", "degraded", "forced-up"].includes(verdict) ? "live" as const : "down" as const
    }
    const change = (p: NetworkInterfaceView) => <TextAction aria-label={t("lines.changeName", { name: p.if_name })} onClick={() => onChange(p)}>{t("lines.change")}</TextAction>

    const strip = (p: NetworkInterfaceView): StripPort => {
        const tech = full ? [p.driver, hasSpeed(p.speed_mbit) && speedLabel(p.speed_mbit)].filter(Boolean).join(", ") || undefined : undefined
        const base = { id: p.key, name: p.if_name, usb: isBeside(p), tech }
        if (p.role === "wan") {
            const state = lineIs(p)
            const domestic = kindOf(p.slot) === "domestic"
            return {
                ...base,
                state: p.carrier ? (state === "live" ? "works" : "cable") : "dark",
                title: portTitle(p),
                detail: t(domestic ? "ports.domesticLine" : "ports.foreignLine"),
                use: { side: "in", icon: domestic ? Building : SatelliteDish, state },
            }
        }
        if (isHome(p)) {
            const here = home?.devices.filter((d) => d.by === "cable" && d.port === p.if_name).length ?? 0
            const now = p.carrier ? t("ports.devices", { count: here }) : t("ports.is.noCable")
            return {
                ...base,
                state: p.carrier ? "works" : "dark",
                title: p.label || t("ports.home"),
                detail: p.label ? t("ports.home") + t("lines.comma") + now : now,
                use: { side: "out", icon: Laptop, state: p.carrier ? "live" : "idle" },
                action: change(p),
            }
        }
        if (p.role === "mgmt") {
            return { ...base, state: p.carrier ? "works" : "dark", title: p.label || roleLabel("mgmt", ""), use: { side: "out", icon: Wrench, state: p.carrier ? "live" : "idle" }, action: change(p) }
        }
        const canHome = !isBeside(p) || p.source === "eth_usb"
        return {
            ...base,
            state: p.carrier ? "cable" : "dark",
            title: t("roles.unassigned"),
            detail: t(`ports.is.${portWord(p)}`),
            action: full ? change(p) : canHome && <TextAction aria-label={t("ports.useForHomeName", { port: p.if_name })} onClick={() => onUseForHome(p)}>{t("ports.useForHome")}</TextAction>,
        }
    }

    const air = (p: NetworkInterfaceView): StripPort => {
        const live = home?.wifi_live.state
        // a free card isn't the home's, but Wi-Fi isn't off while the home's own card is unplugged
        const serves = !!home?.wifi_name && (live === "failed" || (isHome(p) && live !== "off"))
        const open = <Link to="/wifi" className={TEXT_ACTION}>{t("ports.openWifi")}</Link>
        return {
            id: p.key,
            name: cards.map((c) => c.if_name).join(", "),
            state: "works",
            tech: full ? [...new Set(cards.map((c) => c.driver).filter(Boolean))].join(", ") || undefined : undefined,
            title: p.role === "wan" ? portTitle(p) : serves ? home!.wifi_name : t("ports.wifiOff"),
            detail: p.role === "wan" ? t(kindOf(p.slot) === "domestic" ? "ports.domesticLine" : "ports.foreignLine")
                : !serves ? undefined : live === "failed" || live === "starting" ? t(`wifi.${live}`) : t("ports.wifiDevices", { count: home!.wifi }),
            use: p.role === "wan" ? { side: "in", icon: kindOf(p.slot) === "domestic" ? Building : SatelliteDish, state: lineIs(p) }
                : serves ? { side: "out", icon: Smartphone, state: live === "on" ? "live" : live === "failed" ? "down" : "checking" } : undefined,
            action: p.role === "wan" ? undefined : full && !isHome(p) ? change(p) : open,
        }
    }

    return (
        <Section title={t("ports.title")} note={t("ports.note")}>
            {all.length === 0
                ? <p className="py-6 text-text-secondary">{t("ports.empty")}</p>
                : <PortStrip className="pt-2" ports={drawn.map(strip)} wifi={radio && air(radio)} />}
            {rest.length > 0 && (
                <Rows on={rest.map((p) => p.key).join()} instant={mode} className="mt-4 divide-y divide-border-subtle border-t border-border-subtle">
                    {rest.map((p) => (
                        <li key={p.key} className="flex min-h-14 items-center gap-3 py-2">
                            <span className="w-20 shrink-0 truncate font-mono text-xs text-text-secondary" dir="ltr" title={p.if_name}>{p.if_name}</span>
                            <span className="min-w-0 flex-1">
                                <span className="block text-sm font-semibold"><bdi>{p.role === "unassigned" ? roleLabel(p.role, p.slot) : p.label || roleLabel(p.role, p.slot)}</bdi></span>
                                <span className="block text-xs text-text-secondary">{t(p.present ? `ports.is.${portWord(p)}` : "ports.goneKept")}</span>
                            </span>
                            {full && change(p)}
                        </li>
                    ))}
                </Rows>
            )}
        </Section>
    )
}
