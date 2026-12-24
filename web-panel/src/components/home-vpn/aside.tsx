import { useTranslation } from "react-i18next"
import { Calendar, Download, Globe, House, MapPin, Send, Server, Smartphone, Trash2, Wifi, type LucideIcon } from "lucide-react"
import { Section } from "@/components/router/parts"
import { ltr } from "@/lib/net-format"
import { lineName, vpnName, wayOf } from "./story"
import type { TabData } from "./types"

type Tip = [LucideIcon, title: string, text: string]

/** Beside the people: what they can open, or what helps right now. */
export function Aside({ data: { kind, view, run, overview } }: { data: TabData }) {
    const { t } = useTranslation("homeVpn")
    let title = t("open.title")
    let tips: Tip[] = [
        [Globe, t("open.foreign"), t("open.foreignSub", { vpn: vpnName(overview) })],
        [MapPin, t("open.domestic"), wayOf(view, run) === "vps" ? t("open.domesticVPS") : t("open.domesticSub", { line: lineName(view) })],
        [House, t("open.home"), t("open.homeSub")],
    ]
    if (kind === "held" || kind === "setting_up") {
        const name = view.people.length === 1 ? view.people[0].name : ""
        title = t("wait.title")
        tips = [
            [Download, name ? t("wait.app", { name }) : t("wait.anApp"), t("person.apps")],
            [Wifi, t("wait.wifi"), t("wait.wifiSub")],
        ]
    } else if (kind === "new_codes" || (kind === "address_changed" && !view.own_domain)) {
        title = t("handOut.title")
        tips = [
            [Smartphone, t("handOut.here"), t("handOut.hereSub")],
            [Send, t("handOut.far"), t("handOut.farSub")],
            [Trash2, t("handOut.old"), t("handOut.oldSub")],
        ]
    } else if (kind === "vps_down") {
        title = t("check.title")
        tips = [
            [Server, t("check.runs"), t("check.runsSub")],
            [Calendar, t("check.paid"), t("check.paidSub")],
            [MapPin, t("check.address", { address: ltr(view.vps?.address || view.host) }), t("check.addressSub")],
        ]
    }
    return (
        <Section title={title}>
            <ul>
                {tips.map(([Icon, name, text]) => (
                    <li key={name} className="grid grid-cols-[18px_minmax(0,1fr)] gap-x-3.5 border-border-subtle py-3.5 not-first:border-t">
                        <Icon aria-hidden className="mt-px size-[18px] text-text-secondary" />
                        <div>
                            <p className="text-base leading-5 font-medium">{name}</p>
                            <p className="mt-0.5 text-sm text-pretty text-text-secondary">{text}</p>
                        </div>
                    </li>
                ))}
            </ul>
        </Section>
    )
}
