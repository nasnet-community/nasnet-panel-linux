import { Trans, useTranslation } from "react-i18next"
import { useExhaustionPrediction } from "@/lib/queries/use-analytics"
import { TrendingUp, TrendingDown, Minus, AlertTriangle, Gauge, CalendarX, CalendarClock } from "lucide-react"
import { Alert, StatCard } from "@nasnet-community/ui"

function formatBytes(bytes: number): string {
    if (bytes === 0) return "0 B"
    const sizes = ["B", "KB", "MB", "GB", "TB"]
    const i = Math.floor(Math.log(bytes) / Math.log(1024))
    return (bytes / Math.pow(1024, i)).toFixed(1) + " " + sizes[i]
}

/** Four nasnet-ui stat cards: daily average, trend, when data runs out, when it ends. */
export function ExhaustionForecastCards({ subscriptionId }: { subscriptionId: number }) {
    const { t } = useTranslation("subscriptions")
    const { data, isLoading } = useExhaustionPrediction(subscriptionId)
    if (!isLoading && (!data || data.unlimited)) return null

    const noData = !!data && data.daily_avg_bytes === 0
    const trend = data?.usage_trend ?? "stable"
    const trendIcon = { increasing: TrendingUp, decreasing: TrendingDown, stable: Minus }[trend]
    const trendTone = ({ increasing: "destructive", decreasing: "success", stable: "neutral" } as const)[trend]
    const trendLabel = { increasing: t("forecast.trendIncreasing"), decreasing: t("forecast.trendDecreasing"), stable: t("forecast.trendStable") }[trend]
    const confidence = !data ? "" : data.confidence >= 0.8 ? t("forecast.confidenceHigh") : data.confidence >= 0.5 ? t("forecast.confidenceMedium") : t("forecast.confidenceLow")

    return (
        <section className="space-y-2" aria-label={t("forecast.title")}>
            <div className="flex items-center justify-between">
                <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">{t("forecast.title")}</h4>
                {data && !noData && <span className="text-[11px] text-muted-foreground">{t("forecast.confidence", { level: confidence })}</span>}
            </div>
            <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
                <StatCard loading={isLoading} label={t("forecast.dailyAverage")} icon={Gauge}
                    value={noData ? "—" : data ? t("forecast.perDay", { amount: formatBytes(data.daily_avg_bytes) }) : ""}
                    hint={noData ? t("forecast.notEnoughData") : undefined} />
                <StatCard loading={isLoading} label={t("forecast.trend")} icon={trendIcon} tone={noData ? "neutral" : trendTone}
                    value={noData ? "—" : trendLabel} />
                <StatCard loading={isLoading} label={t("forecast.dataRunsOut")} icon={CalendarX}
                    tone={data?.will_exhaust_first ? "destructive" : "neutral"}
                    value={noData ? "—" : data?.exhaustion_date ?? "—"} />
                <StatCard loading={isLoading} label={t("forecast.subscriptionEnds")} icon={CalendarClock}
                    value={data?.end_date ?? t("swipe.noExpiry")} />
            </div>
        </section>
    )
}

/** Warning shown when data runs out before the subscription ends. */
export function ExhaustionWarning({ subscriptionId }: { subscriptionId: number }) {
    const { t } = useTranslation("subscriptions")
    const { data } = useExhaustionPrediction(subscriptionId)
    if (!data || data.unlimited || data.daily_avg_bytes === 0 || !data.will_exhaust_first) return null
    return (
        <Alert variant="warning" role="status">
            <AlertTriangle />
            <span>
                <Trans
                    t={t}
                    i18nKey="forecast.warning"
                    values={{ days: data.days_remaining, early: data.days_until_expiry - data.days_remaining }}
                    components={{ strong: <strong /> }}
                />
            </span>
        </Alert>
    )
}
