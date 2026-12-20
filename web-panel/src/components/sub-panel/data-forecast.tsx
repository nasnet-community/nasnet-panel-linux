import { useSubExhaustionPrediction } from "@/lib/queries/use-sub-panel-analytics"
import { Card, CardContent } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { cn, formatBytes, parseDateLocal } from "@/lib/utils"
import { AlertCircle, AlertTriangle, Activity } from "lucide-react"
import type { ReactNode } from "react"
import { useTranslation } from "react-i18next"
import type { SubPanelData } from "@/lib/types/sub-panel"
import { hasEndDate, hasEnded, isCancelled, shortDate, TREND_STYLE } from "./plan-state"

function ForecastFrame({ children }: { children: ReactNode }) {
    const { t } = useTranslation("customer")
    return (
        <Card className="border-border/50 bg-card py-0 gap-0">
            <CardContent className="p-3.5 sm:p-4 md:p-5 space-y-3">
                <div className="flex items-center gap-2">
                    <Activity className="w-4 h-4 text-emerald-400" />
                    <h2 className="text-sm font-medium text-muted-foreground">{t("forecast.title")}</h2>
                </div>
                {children}
            </CardContent>
        </Card>
    )
}

function Figure({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
    return (
        <div className="space-y-0.5">
            <p className="text-xs text-muted-foreground">{label}</p>
            <div className={cn("flex items-center gap-1 text-sm font-semibold", className)}>{children}</div>
        </div>
    )
}

interface DataForecastProps {
    data: SubPanelData
    uuid: string
}

export function DataForecast({ data: sub, uuid }: DataForecastProps) {
    const { t } = useTranslation("customer")
    const { data, isLoading, isError } = useSubExhaustionPrediction(uuid)

    if (isLoading) {
        return (
            <Card className="border-border/50 bg-card py-0 gap-0">
                <CardContent className="p-3.5 sm:p-4 md:p-5 space-y-3">
                    <Skeleton className="h-4 w-32" />
                    <div className="grid grid-cols-2 gap-3">
                        <Skeleton className="h-12" />
                        <Skeleton className="h-12" />
                    </div>
                </CardContent>
            </Card>
        )
    }

    // Unlimited plans have no exhaustion concept — nothing to show.
    if (data?.unlimited) return null

    if (hasEnded(sub)) {
        return (
            <ForecastFrame>
                <div className="flex items-start gap-2 rounded-md bg-red-500/10 border border-red-500/20 p-2.5 text-xs text-red-600 dark:text-red-400">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>
                        {isCancelled(sub)
                            ? t("forecast.cancelled")
                            : sub.end_date
                            ? t("forecast.endedOn", { date: shortDate(new Date(sub.end_date)), remaining: sub.data_remaining_display })
                            : t("forecast.ended", { remaining: sub.data_remaining_display })}
                    </span>
                </div>
            </ForecastFrame>
        )
    }

    if (isError) {
        return <ForecastFrame><p className="text-xs text-muted-foreground">{t("forecast.unavailable")}</p></ForecastFrame>
    }
    if (!data || data.confidence === 0 || data.daily_avg_bytes === 0) {
        return <ForecastFrame><p className="text-xs text-muted-foreground">{t("forecast.notEnough")}</p></ForecastFrame>
    }

    const trend = TREND_STYLE[data.usage_trend]
    const TrendIcon = trend.icon
    // How much earlier the data runs out than the plan ends.
    const daysShort = data.days_until_expiry - data.days_remaining

    return (
        <ForecastFrame>
            <div className="grid grid-cols-2 gap-3">
                <Figure label={t("forecast.dailyUse")}>{formatBytes(data.daily_avg_bytes, 1)}</Figure>
                <Figure label={t("forecast.trend")} className={trend.color}>
                    <TrendIcon className="w-3.5 h-3.5" />
                    {trend.label}
                </Figure>
                <Figure label={t("forecast.dataLastsUntil")}>
                    {data.exhaustion_date ? `~${shortDate(parseDateLocal(data.exhaustion_date))}` : "—"}
                </Figure>
                {hasEndDate(sub) && sub.end_date ? (
                    <Figure label={t("forecast.planEnds")}>{shortDate(new Date(sub.end_date))}</Figure>
                ) : (
                    <Figure label={t("forecast.daysOfDataLeft")}>{t("forecast.daysValue", { count: data.days_remaining })}</Figure>
                )}
            </div>

            {data.will_exhaust_first && (
                <div className="flex items-start gap-2 rounded-md bg-amber-500/10 border border-amber-500/20 p-2.5 text-xs text-amber-700 dark:text-amber-400">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>
                        {daysShort > 0
                            ? t("forecast.runsOutDaysBefore", { count: daysShort })
                            : t("forecast.runsOutBefore")}
                    </span>
                </div>
            )}
        </ForecastFrame>
    )
}
