import { useTranslation } from "react-i18next"
import { Loaded, Rows } from "@/components/motion"
import { useNodes } from "@/lib/queries"
import { useBlockedDomains } from "@/lib/queries/use-analytics"
import { loss, ltr } from "./format"
import { Card, PartError, PathRow, RowsSkeleton, TextLink } from "./parts"
import { blockedState, failed } from "./server-facts"

const DAYS = 1
const SHOWN = 4
const number = (n: number) => n.toLocaleString("en-US")

/** The same in one row, for a router. Few have block rules or access logs, so it shows only when there is something to tell. */
export function BlockedRow() {
    const { t } = useTranslation("dashboard")
    const { data } = useBlockedDomains(DAYS, SHOWN)
    if (!data?.domains.length) return null
    const n = data.total_rejected
    return <PathRow title={t("blocked.title")} sub={t("blocked.mostly", { domain: ltr(data.domains[0].domain) })} end={t("blocked.inDay", { count: n, n: number(n) })} to="/access-logs" />
}

/** What the block rules stopped lately. */
export function BlockedSites() {
    const { t } = useTranslation("dashboard")
    const blocked = useBlockedDomains(DAYS, SHOWN)
    const nodes = useNodes()
    const state = blockedState(blocked, nodes)

    const all = nodes.data ?? []
    const counting = all.filter((n) => n.enable_access_log).length
    const page = () => {
        if (state === "error") return <PartError query={failed(blocked) ? blocked : nodes}>{t("blocked.error")}</PartError>
        if (state === "off") {
            return (
                <p className="text-sm text-pretty text-text-secondary">
                    {t("blocked.off")} <TextLink to={all.length === 1 ? `/nodes/${all[0].id}?tab=settings` : "/nodes"}>{t("blocked.settings")}</TextLink>
                </p>
            )
        }
        if (state === "none") return <p className="text-sm text-pretty text-text-secondary">{t("blocked.none")}</p>
        const { domains, total_rejected: n, rejection_rate: share } = blocked.data!
        return (
            <>
                <p className="mb-1 text-sm text-text-secondary tabular-nums">{t(share >= 0.05 ? "blocked.share" : "blocked.total", { count: n, n: number(n), share: loss(share) })}</p>
                <Rows as="ol" on={domains.map((d) => d.domain).join()}>
                    {domains.map((d) => (
                        <li key={d.domain} className="flex items-baseline justify-between gap-4 border-border-subtle py-2 text-sm not-first:border-t">
                            <bdi dir="ltr" title={d.domain} className="line-clamp-2 min-w-0 wrap-anywhere rtl:text-right">{d.domain}</bdi>
                            <span className="shrink-0 tabular-nums text-text-secondary">{number(d.rejected_count)}</span>
                        </li>
                    ))}
                </Rows>
            </>
        )
    }
    return (
        <Card title={t("blocked.title")} right={<span className="text-sm text-text-secondary">{t("blocked.when")}</span>}>
            <Loaded ready={state !== "loading"} skeleton={<RowsSkeleton rows={SHOWN} className="h-[37px]" />}>{state !== "loading" && page()}</Loaded>
            {(state === "list" || state === "none") && counting > 0 && counting < all.length && (
                <p className="border-t border-border-subtle pt-2.5 pb-1 text-xs text-muted-foreground">{t("blocked.partly", { n: String(counting), all: String(all.length) })}</p>
            )}
        </Card>
    )
}
