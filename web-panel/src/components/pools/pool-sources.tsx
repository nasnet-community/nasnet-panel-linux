import { AlertTriangle, FileText, Link2, Settings2 } from "lucide-react"
import { useTranslation } from "react-i18next"
import i18n from "@/i18n"
import { Button } from "@/components/ui/button"
import type { OutboundPool } from "@/lib/api/outbound-pools"
import { fullDate, intervalLabel, num, relativeTime, sourceHost } from "./pool-display"

// Strategies with a label under cores:pools.strategy.
const strategies = new Set(["leastping", "random", "roundrobin", "leastload"])
export const strategyLabel = (strategy?: string) => strategy && strategies.has(strategy) ? i18n.t(`cores:pools.strategy.${strategy}`) : strategy ?? ""

export function PoolSources({ pool, onEdit, editDisabled }: { pool: OutboundPool, onEdit: () => void, editDisabled: boolean }) {
    const { t } = useTranslation("cores")
    const settings: [string, string][] = [
        [t("pools.sources.scanMode"), pool.stop_when_full ? t("pools.sources.stopAt", { count: pool.max_active }) : t("pools.sources.testEvery")],
        [t("pools.sources.threads"), num(pool.concurrency)],
        [t("pools.sources.maxLatency"), `${num(pool.max_delay_ms)} ms`],
        [t("pools.sources.retries"), num(pool.retries)],
        [t("pools.sources.dropAfter"), t("pools.sources.failedScans", { count: pool.failure_threshold })],
        [t("pools.sources.refreshRescan"), `${intervalLabel(pool.refresh_seconds)} · ${intervalLabel(pool.rescan_seconds)}`],
        [t("pools.sources.strategy"), strategyLabel(pool.balancer.strategy)],
        [t("pools.sources.probeUrls"), pool.test_urls.map(sourceHost).join(", ")],
    ]
    return <div>
        <ul className="divide-y">
            {pool.sources.map((source, index) => {
                const Icon = source.kind === "url" ? Link2 : FileText
                return <li key={source.id ?? index} className="flex items-center gap-3 px-4 sm:px-5 py-3">
                    <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted/60"><Icon className="size-4 text-muted-foreground" /></span>
                    <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium truncate">{source.name || t("pools.sources.sourceN", { n: index + 1 })}</p>
                        <p className="text-[12px] text-muted-foreground truncate">
                            <span className="font-mono">{source.kind === "url" ? sourceHost(source.url) : t("pools.sources.pastedList")}</span>
                            {" · "}<span className="tabular-nums">{num(source.link_count ?? 0)}</span> {t("pools.sources.links")}
                        </p>
                        {source.last_error && <p className="mt-1 flex items-start gap-1.5 text-xs text-amber-500"><AlertTriangle className="size-3 mt-0.5 shrink-0" /><span className="break-words">{source.last_error}{source.fetched_at && t("pools.sources.usingPrevious")}</span></p>}
                    </div>
                    <span className="shrink-0 text-xs text-muted-foreground tabular-nums" title={fullDate(source.fetched_at)}>{source.kind === "url" ? source.fetched_at ? t("pools.sources.fetched", { when: relativeTime(source.fetched_at).toLowerCase() }) : t("pools.sources.notFetched") : ""}</span>
                </li>
            })}
        </ul>
        <div className="border-t bg-muted/20 px-4 sm:px-5 py-4">
            <div className="flex items-center justify-between gap-3">
                <p className="text-[12px] font-medium uppercase tracking-wide text-muted-foreground">{t("pools.sources.scanSettings")}</p>
                <Button size="sm" variant="ghost" className="h-7 -me-2 text-xs" disabled={editDisabled} onClick={onEdit}><Settings2 className="size-3.5 me-1.5" />{t("detail.edit")}</Button>
            </div>
            <dl className="mt-2 grid grid-cols-2 sm:grid-cols-4 gap-x-6 gap-y-3">
                {settings.map(([label, value]) => <div key={label} className="min-w-0">
                    <dt className="text-[12px] text-muted-foreground">{label}</dt>
                    <dd className="text-sm truncate tabular-nums" title={value}>{value}</dd>
                </div>)}
            </dl>
        </div>
    </div>
}
