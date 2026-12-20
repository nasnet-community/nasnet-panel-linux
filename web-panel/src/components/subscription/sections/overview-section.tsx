import type { ReactNode } from "react"
import { Upload, Download, Infinity as InfinityIcon } from "lucide-react"
import { useTranslation } from "react-i18next"
import { intlLocale } from "@/i18n/format"
import { Badge } from "@/components/ui/badge"
import { Sparkline } from "@/components/ui/sparkline"
import { ExhaustionForecastCards, ExhaustionWarning } from "@/components/subscription/exhaustion-prediction-card"
import { useSubscriptionUsageHistory } from "@/lib/queries"
import { cn, formatBytes } from "@/lib/utils"
import { getUsageBarColor } from "@/lib/constants/usage-thresholds"
import type { Subscription } from "@/lib/types"
import type { SubscriptionDerived } from "@/lib/subscription-derived"

interface OverviewSectionProps {
    subscription: Subscription
    derived: SubscriptionDerived
    /** Shown right after the forecast cards (the QR, key and UUID). */
    afterCards?: ReactNode
}

function formatLongDate(dateStr: string): string {
    return new Date(dateStr).toLocaleDateString(intlLocale(), { year: "numeric", month: "long", day: "numeric" })
}

export function OverviewSection({ subscription, derived, afterCards }: OverviewSectionProps) {
    const { t } = useTranslation("subscriptions")
    const { data: usageHistory = [] } = useSubscriptionUsageHistory(subscription.id, 30)
    const sparklineData = usageHistory.map((p) => p.data_used)
    const daysColor = derived.isUnlimitedExpiry
        ? "text-foreground"
        : derived.daysRemaining <= 3
            ? "text-red-500"
            : derived.daysRemaining <= 7
                ? "text-amber-500"
                : "text-foreground"
    const usageBarColor = getUsageBarColor(derived.usagePercent)
    const showForecast = subscription.status === "active" && !derived.isUnlimitedData

    return (
        // Forecast cards first, outside the bordered box so they get its full width;
        // then the QR, key and UUID; then the forecast warning right before the box with the chart.
        <div className="space-y-3">
            {showForecast && <ExhaustionForecastCards subscriptionId={subscription.id} />}
            {afterCards}
            {showForecast && <ExhaustionWarning subscriptionId={subscription.id} />}
        <div className="rounded-lg border p-3 space-y-3">

            {/* Days left | Lifetime | Traffic | Created, in one row above the usage bar (2×2 on phones). */}
            <div className="grid grid-cols-2 rounded-md border sm:grid-cols-[1fr_0.8fr_1.6fr_1.2fr] [&>*]:border-border sm:divide-x sm:rtl:divide-x-reverse max-sm:[&>*:nth-child(odd)]:border-e max-sm:[&>*:nth-child(-n+2)]:border-b">
                <div className="px-3 py-2">
                    <p className="text-[11px] uppercase tracking-wider text-muted-foreground">{t("overview.daysLeft")}</p>
                    <p className={cn("text-sm font-semibold tabular-nums", daysColor)}>
                        {derived.isUnlimitedExpiry ? (
                            <InfinityIcon className="inline h-4 w-4" aria-label={t("usage.unlimited")} />
                        ) : (
                            derived.daysRemaining.toLocaleString(intlLocale())
                        )}
                    </p>
                </div>
                <div className="px-3 py-2">
                    <p className="text-[11px] uppercase tracking-wider text-muted-foreground">{t("overview.lifetime")}</p>
                    <p className="text-sm font-semibold tabular-nums">
                        {(subscription.lifetime_data_used || 0) > 0 ? formatBytes(subscription.lifetime_data_used) : "—"}
                    </p>
                </div>
                <div className="px-3 py-2">
                    <p className="text-[11px] uppercase tracking-wider text-muted-foreground">{t("overview.traffic")}</p>
                    <p className="flex flex-wrap items-center gap-x-2 text-sm font-semibold tabular-nums">
                        <span className="inline-flex items-center gap-0.5" title={t("overview.upload")}>
                            <Upload className="h-3 w-3 text-blue-500" aria-label={t("overview.upload")} />
                            {formatBytes(subscription.data_upload || 0)}
                        </span>
                        <span className="inline-flex items-center gap-0.5" title={t("overview.download")}>
                            <Download className="h-3 w-3 text-emerald-500" aria-label={t("overview.download")} />
                            {formatBytes(subscription.data_download || 0)}
                        </span>
                    </p>
                </div>
                <div className="px-3 py-2">
                    <p className="text-[11px] uppercase tracking-wider text-muted-foreground">{t("overview.createdLabel")}</p>
                    <p className="text-sm font-semibold">{formatLongDate(subscription.created_at)}</p>
                </div>
            </div>

            {/* Usage bar */}
            <div className="space-y-1">
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                    <span>{formatBytes(subscription.data_used)}</span>
                    <span>{derived.isUnlimitedData ? t("usage.unlimited") : derived.limitDisplay}</span>
                </div>
                <div className="h-2 bg-muted rounded-full overflow-hidden">
                    <div
                        className={cn("h-full rounded-full transition-all", usageBarColor)}
                        style={{
                            width: derived.isUnlimitedData ? "3%" : `${Math.max(derived.usagePercent, 1)}%`,
                        }}
                    />
                </div>
                {!derived.isUnlimitedData && (
                    <p className="text-[11px] text-muted-foreground">{t("usage.percentUsed", { percent: derived.usagePercent.toLocaleString(intlLocale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 }) })}</p>
                )}
            </div>

            {/* Sparkline — only renders when at least two days of data accrued */}
            {sparklineData.length >= 2 && sparklineData.some((v) => v > 0) && (
                <div className="space-y-0.5">
                    <div className="flex items-center justify-between text-[11px] text-muted-foreground uppercase tracking-wider">
                        <span>{t("overview.lastDays", { count: sparklineData.length })}</span>
                        <span>{t("overview.dailyUsage")}</span>
                    </div>
                    <Sparkline data={sparklineData} height={36} color="var(--primary)" />
                </div>
            )}

        </div>
        </div>
    )
}

/** Status and Manual badges for the subscription. */
export function SubscriptionStatusStrip({ subscription }: { subscription: Subscription }) {
    const { t } = useTranslation("subscriptions")
    const statusTone: Record<string, "success" | "warning" | "danger" | "secondary"> = {
        active: "success",
        paused: "warning",
        expired: "danger",
        cancelled: "danger",
        traffic_exhausted: "danger",
    }
    const statusLabel = subscription.status === "traffic_exhausted" ? t("filters.exhausted") : t(`status.${subscription.status}`, { defaultValue: subscription.status })

    // Status (and Manual) badges; the label line at the top of the pane shows them after the name.
    return (
        <>
            <Badge variant={statusTone[subscription.status] || "secondary"} className="shrink-0 text-xs px-2 py-0.5 uppercase">
                {statusLabel}
            </Badge>
            {/* Maintenance is separate from the status: the subscription stays active, but the customer sees a notice. */}
            {subscription.maintenance_mode && (
                <Badge variant="warning" className="shrink-0 text-xs px-2 py-0.5 uppercase">
                    {t("status.maintenance")}
                </Badge>
            )}
            {subscription.is_manual && (
                <Badge variant="outline" className="shrink-0 text-xs px-2 py-0.5 uppercase">
                    {t("filters.manual")}
                </Badge>
            )}
        </>
    )
}
