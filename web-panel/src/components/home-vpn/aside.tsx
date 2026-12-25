import { useTranslation } from "react-i18next"
import { Calendar, Download, MapPin, Send, Server, Smartphone, Trash2, Wifi, type LucideIcon } from "lucide-react"
import { Section } from "@/components/router/parts"
import { ltr } from "@/lib/net-format"
import type { helpFor } from "./story"
import type { TabData } from "./types"

type Tip = [LucideIcon, title: string, text: string]

/** Beside the people: what helps right now. */
export function Aside({ help, view }: { help: NonNullable<ReturnType<typeof helpFor>>; view: TabData["view"] }) {
    const { t } = useTranslation("homeVpn")
    let tips: Tip[]
    if (help === "wait") {
        const name = view.people.length === 1 ? view.people[0].name : ""
        tips = [
            [Download, name ? t("wait.app", { name }) : t("wait.anApp"), t("wait.apps")],
            [Wifi, t("wait.wifi"), t("wait.wifiSub")],
        ]
    } else if (help === "handOut") {
        tips = [
            [Smartphone, t("handOut.here"), t("handOut.hereSub")],
            [Send, t("handOut.far"), t("handOut.farSub")],
            [Trash2, t("handOut.old"), t("handOut.oldSub")],
        ]
    } else {
        tips = [
            [Server, t("check.runs"), t("check.runsSub")],
            [Calendar, t("check.paid"), t("check.paidSub")],
            [MapPin, t("check.address", { address: ltr(view.vps?.address || view.host) }), t("check.addressSub")],
        ]
    }
    return (
        <Section title={t(`${help}.title`)}>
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
