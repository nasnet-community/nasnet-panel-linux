import { useTranslation } from "react-i18next"
import i18n from "@/i18n"
import { intlLocale } from "@/i18n/format"
import { cn } from "@/lib/utils"

interface Props {
    /** How many prefixes the floor layer holds. */
    geoipPrefixes: number
    /** Whether this dnsmasq build can populate the resolved-name sets. */
    domainLayer: boolean
    /** When the prefix list last came from upstream; null means the build's own. */
    rangesFetchedAt: string | null
    lanCidr: string
    domesticLabel: string
    foreignLabel: string
}

interface Rung {
    marker: string
    title: string
    /** Just enough for the one-line strip. */
    short: string
    detail: string
    egress: string
    state: string
    live: boolean
}

/** Plain-language age, so staleness is legible without arithmetic. */
function freshness(iso: string | null): string {
    if (!iso) return i18n.t("router:ladder.builtIn")
    const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000)
    if (days < 1) return i18n.t("router:ladder.today")
    if (days === 1) return i18n.t("router:ladder.yesterday")
    return i18n.t("router:ladder.daysAgo", { count: days })
}

function buildRungs({
    geoipPrefixes,
    domainLayer,
    rangesFetchedAt,
    domesticLabel,
    foreignLabel,
}: Props): Rung[] {
    return [
        {
            marker: "1",
            title: i18n.t("router:ladder.r1Title"),
            short: i18n.t("router:ladder.r1Short"),
            detail: i18n.t("router:ladder.r1Detail", { freshness: freshness(rangesFetchedAt) }),
            egress: domesticLabel,
            state: i18n.t("router:ladder.prefixes", {
                count: geoipPrefixes,
                formatted: geoipPrefixes.toLocaleString(intlLocale()),
            }),
            live: true,
        },
        {
            marker: "2",
            title: i18n.t("router:ladder.r2Title"),
            short: i18n.t("router:ladder.r2Short"),
            detail: domainLayer
                ? i18n.t("router:ladder.r2Active")
                : i18n.t("router:ladder.r2Missing"),
            egress: domesticLabel,
            state: domainLayer ? i18n.t("router:ladder.active") : i18n.t("router:ladder.unavailable"),
            live: domainLayer,
        },
        {
            marker: "→",
            title: i18n.t("router:ladder.r3Title"),
            short: i18n.t("router:ladder.r3Short"),
            detail: i18n.t("router:ladder.r3Detail"),
            egress: foreignLabel,
            state: i18n.t("router:ladder.alwaysLast"),
            live: true,
        },
    ]
}

/** What happens to a LAN packet, in the order the kernel tries it. Numbered
 *  because it is a sequence: domestic first, foreign catch-all last. */
export function ClassificationLadder(props: Props) {
    const { t } = useTranslation("router")
    const { lanCidr } = props
    const rungs = buildRungs(props)

    return (
        <div>
            <p className="text-text-tertiary font-mono text-xs">{lanCidr || t("roles.lan")}</p>

            <ol className="mt-3 space-y-0">
                {rungs.map((r, i) => (
                    <li key={r.marker} className="relative flex gap-3 pb-5 last:pb-0">
                        {/* Connector, drawn only between rungs. */}
                        {i < rungs.length - 1 && (
                            <span
                                aria-hidden
                                className="bg-border-subtle absolute top-6 bottom-0 start-[11px] w-px"
                            />
                        )}
                        <span
                            aria-hidden
                            className={cn(
                                "relative z-10 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border font-mono text-[12px]",
                                r.marker === "→" && "rtl:-scale-x-100",
                                r.live
                                    ? "border-border-strong bg-surface-1 text-text-secondary"
                                    : "border-border-subtle bg-surface-2 text-text-disabled",
                            )}
                        >
                            {r.marker}
                        </span>

                        <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                                <p
                                    className={cn(
                                        "text-sm font-medium",
                                        !r.live && "text-text-disabled",
                                    )}
                                >
                                    {r.title}
                                </p>
                                <span
                                    className={cn(
                                        "font-mono text-xs tabular-nums",
                                        r.live ? "text-text-tertiary" : "text-status-warning",
                                    )}
                                >
                                    {r.state}
                                </span>
                            </div>
                            <p
                                className={cn(
                                    "mt-0.5 text-xs",
                                    r.live ? "text-text-secondary" : "text-text-tertiary",
                                )}
                            >
                                {r.detail}
                            </p>
                            <p className="text-text-tertiary mt-1 text-xs">
                                {t("ladder.leavesVia")}{" "}
                                <span className="text-text-secondary font-medium">{r.egress}</span>
                            </p>
                        </div>
                    </li>
                ))}
            </ol>

            <p className="text-text-tertiary border-border-subtle mt-4 border-t pt-3 text-xs">
                {t("ladder.footer")}
            </p>
        </div>
    )
}
