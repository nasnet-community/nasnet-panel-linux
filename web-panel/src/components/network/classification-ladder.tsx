import { useTranslation } from "react-i18next"
import i18n from "@/i18n"
import { intlLocale } from "@/i18n/format"
import { cn } from "@/lib/utils"

interface Props {
    /** How many address ranges the list holds. */
    geoipPrefixes: number
    /** Whether this router's name service can mark the addresses it looks up. */
    domainLayer: boolean
    /** When the list last came from outside; null means the build's own. */
    rangesFetchedAt: string | null
    domesticLabel: string
    foreignLabel: string
}

/** Plain-language age, so staleness is legible without arithmetic. */
function freshness(iso: string | null): string {
    if (!iso) return i18n.t("router:ladder.builtIn")
    const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000)
    if (days < 1) return i18n.t("router:ladder.today")
    if (days === 1) return i18n.t("router:ladder.yesterday")
    return i18n.t("router:ladder.daysAgo", { count: days })
}

/** Which way a site goes, in the order the router decides it. */
export function ClassificationLadder({ geoipPrefixes, domainLayer, rangesFetchedAt, domesticLabel, foreignLabel }: Props) {
    const { t } = useTranslation("router")
    const rungs = [
        {
            key: "address",
            detail: `${t("ladder.ranges", { count: geoipPrefixes, formatted: geoipPrefixes.toLocaleString(intlLocale()) })} ${freshness(rangesFetchedAt)}`,
            over: domesticLabel,
            works: true,
        },
        { key: "name", detail: t(domainLayer ? "ladder.nameWorks" : "ladder.nameMissing"), over: domesticLabel, works: domainLayer },
        { key: "rest", detail: t("ladder.restDetail"), over: foreignLabel, works: true },
    ]
    return (
        <>
            <ol className="divide-y divide-border-subtle border-y border-border-subtle">
                {rungs.map((r, i) => (
                    <li key={r.key} className="flex gap-4 py-3 text-sm">
                        <span aria-hidden className="w-4 shrink-0 text-text-secondary tabular-nums">{i + 1}</span>
                        <div className="min-w-0">
                            <p className="font-semibold">{t(`ladder.${r.key}`)}</p>
                            <p className={cn("mt-0.5", r.works ? "text-text-secondary" : "text-warning-text")}>{r.detail}</p>
                            {r.works && <p className="mt-0.5 text-text-secondary">{t("ladder.over", { line: r.over })}</p>}
                        </div>
                    </li>
                ))}
            </ol>
            <p className="mt-3 text-sm text-text-secondary">{t("ladder.footer")}</p>
        </>
    )
}
