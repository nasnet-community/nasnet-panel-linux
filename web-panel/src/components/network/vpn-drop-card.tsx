import { useTranslation } from "react-i18next"
import { Globe, MapPin, RefreshCw } from "lucide-react"
import { Section } from "@/components/router/parts"
import { cn } from "@/lib/utils"
import { dayAtTime, howLong } from "@/lib/when"
import type { NetworkOverview } from "@/lib/types/setup"

// how often the router sets a dead VPN up again
const EVERY_MINUTES = 2

/** What happens to the sites when no VPN answers. Not a setting, so it is only said. */
export function VpnDropCard({ many, line, drop, wide }: { many: boolean; line: string | null; drop?: NetworkOverview["last_vpn_drop"]; /** On its own in the row. */ wide?: boolean }) {
    const { t } = useTranslation("router")
    const rows = [
        { icon: Globe, title: t("vpn.drop.foreign"), says: t("vpn.drop.foreignSays") },
        line
            ? { icon: MapPin, title: t("vpn.drop.domestic"), says: t("vpn.drop.domesticSays", { line }) }
            : { icon: MapPin, title: t("vpn.drop.domesticToo"), says: t("vpn.drop.domesticTooSays") },
        { icon: RefreshCw, title: t("vpn.drop.again"), says: t("vpn.drop.againSays", { count: EVERY_MINUTES }) },
    ]
    const lasted = drop?.to ? howLong((Date.parse(drop.to) - Date.parse(drop.from)) / 1000) : ""
    return (
        <Section title={t(many ? "vpn.drop.titleAll" : "vpn.drop.title")}>
            <ul className={cn("divide-y divide-border-subtle", wide && "lg:grid lg:grid-cols-3 lg:gap-x-6 lg:divide-y-0")}>
                {rows.map(({ icon: Icon, title, says }) => (
                    <li key={title} className="grid grid-cols-[20px_minmax(0,1fr)] gap-x-3 py-3">
                        <Icon aria-hidden className="mt-0.5 size-[18px] text-text-secondary" />
                        <div>
                            <p className="font-medium">{title}</p>
                            <p className="text-sm text-text-secondary">{says}</p>
                        </div>
                    </li>
                ))}
            </ul>
            {drop && (
                <p className="border-t border-border-subtle pt-3 text-sm text-text-secondary">
                    {!drop.to ? t("vpn.drop.now", { when: dayAtTime(drop.from) })
                        : drop.taken_over_by ? t("vpn.drop.tookOver", { when: dayAtTime(drop.from), name: drop.taken_over_by, long: lasted })
                            : t("vpn.drop.last", { when: dayAtTime(drop.from), long: lasted })}
                </p>
            )}
        </Section>
    )
}
