import type { NodeDigest } from "@/lib/types"
import { useTranslation } from "react-i18next"
import i18n from "@/i18n"
import { intlLocale } from "@/i18n/format"
import { cn } from "@/lib/utils"

type Day = NodeDigest["uptime"]["days"][number]

const DAYS = 30

function durationText(sec: number): string {
    if (sec < 60) return i18n.t("nodes:uptime.sec", { s: sec })
    if (sec < 3600) return i18n.t("nodes:uptime.min", { m: Math.round(sec / 60) })
    return i18n.t("nodes:duration.hm", { h: Math.floor(sec / 3600), m: Math.round((sec % 3600) / 60) })
}

function dayLabel(date: string): string {
    return new Date(`${date}T12:00:00Z`).toLocaleDateString(intlLocale(), { month: "short", day: "numeric" })
}

/** Healthy days stay grey; color only marks time the node was down. */
function markClass(d: Day | undefined): string {
    if (!d || d.observed_sec + d.planned_sec === 0) return "ring-1 ring-inset ring-foreground/15"
    if (d.downtime_sec === 0) return d.planned_sec > 0 ? "bg-info/75" : "bg-foreground/15"
    if (d.downtime_sec < 300) return "bg-warning/55"
    if (d.downtime_sec < 3600) return "bg-warning"
    return "bg-destructive"
}

function markTitle(date: string, d: Day | undefined, today: boolean): string {
    const head = today ? i18n.t("nodes:uptime.soFar", { date: dayLabel(date) }) : dayLabel(date)
    if (!d || d.observed_sec + d.planned_sec === 0) return i18n.t("nodes:uptime.noRecord", { head })
    if (d.downtime_sec > 0) return i18n.t("nodes:uptime.down", { head, duration: durationText(d.downtime_sec), count: d.outages })
    if (d.planned_sec > 0) return i18n.t("nodes:uptime.planned", { head, duration: durationText(d.planned_sec) })
    return i18n.t("nodes:uptime.noOutages", { head })
}

/** The last 30 UTC days, oldest first, today last and outlined. */
export function UptimeStrip({ days, compact, className }: { days: Day[]; compact?: boolean; className?: string }) {
    const { t } = useTranslation("nodes")
    const byDate = new Map(days.map((d) => [d.date, d]))
    const today = new Date()
    const dates = Array.from({ length: DAYS }, (_, i) => {
        const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - (DAYS - 1 - i)))
        return d.toISOString().slice(0, 10)
    })
    return (
        <span role="img" dir="ltr" aria-label={t("uptime.label")} className={cn("flex items-stretch", compact ? "h-3 gap-px" : "h-3.5 gap-0.5", className)}>
            {dates.map((date, i) => {
                const d = byDate.get(date)
                const isToday = i === DAYS - 1
                return (
                    <i
                        key={date}
                        title={markTitle(date, d, isToday)}
                        className={cn(
                            "rounded-[1.5px]",
                            compact ? "w-[3px]" : "w-[5px]",
                            markClass(d),
                            isToday && "outline outline-1 outline-offset-1 outline-muted-foreground",
                        )}
                    />
                )
            })}
        </span>
    )
}
