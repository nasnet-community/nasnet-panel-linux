import { useState, useMemo } from "react"
import { Bar, BarChart, ResponsiveContainer, YAxis, Tooltip, XAxis, CartesianGrid } from "recharts"
import { formatBytes } from "@/lib/utils"
import { Loader2 } from "lucide-react"
import { useTranslation } from "react-i18next"
import { intlLocale } from "@/i18n/format"
import { useNodeDailyTraffic } from "@/lib/queries/use-nodes"
import { useChartPalette, tooltipContentStyle } from "@/lib/design/palette"

interface TrafficSummaryChartProps {
    nodeId: number
    enabled?: boolean
}

export function TrafficSummaryChart({ nodeId, enabled = true }: TrafficSummaryChartProps) {
    const { t } = useTranslation("node")
    const c = useChartPalette()
    const [period, setPeriod] = useState<7 | 30>(7)
    const { data: rawData, isLoading } = useNodeDailyTraffic(nodeId, period, enabled)

    const chartData = useMemo(() => {
        if (!rawData) return []
        return rawData.map((d) => ({
            date: new Date(d.date).toLocaleDateString(intlLocale(), { month: "short", day: "numeric" }),
            uplink: d.uplink,
            downlink: d.downlink,
            total: d.uplink + d.downlink,
        }))
    }, [rawData])

    const totals = useMemo(() => {
        if (!rawData || rawData.length === 0) return { uplink: 0, downlink: 0, total: 0 }
        const up = rawData.reduce((s, d) => s + d.uplink, 0)
        const down = rawData.reduce((s, d) => s + d.downlink, 0)
        return { uplink: up, downlink: down, total: up + down }
    }, [rawData])

    const formatTrafficAxis = (value: number) => {
        if (value === 0) return "0"
        if (value >= 1_099_511_627_776) return `${(value / 1_099_511_627_776).toFixed(1)}TB`
        if (value >= 1_073_741_824) return `${(value / 1_073_741_824).toFixed(1)}GB`
        if (value >= 1_048_576) return `${(value / 1_048_576).toFixed(0)}MB`
        return `${(value / 1024).toFixed(0)}KB`
    }

    return (
        <div className="flex flex-col h-full">
            {/* Header with period toggle and summary */}
            <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-3">
                    <div className="flex items-center gap-1 bg-muted/30 rounded-lg p-0.5">
                        {([7, 30] as const).map((p) => (
                            <button
                                key={p}
                                onClick={() => setPeriod(p)}
                                className={`px-2.5 py-1 rounded-md text-[12px] font-bold transition-all ${
                                    period === p
                                        ? "bg-foreground text-background shadow-sm"
                                        : "text-muted-foreground hover:text-foreground"
                                }`}
                            >
                                {t("trafficChart.days", { count: p })}
                            </button>
                        ))}
                    </div>
                    {isLoading && <Loader2 className="w-3.5 h-3.5 animate-spin text-muted-foreground/50" />}
                </div>
                <div className="flex items-center gap-4 text-[12px]">
                    <div className="flex items-center gap-1.5">
                        <div className="w-2 h-2 rounded-full bg-blue-500" />
                        <span className="text-muted-foreground font-bold uppercase tracking-wider">{t("statCards.up")}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                        <div className="w-2 h-2 rounded-full bg-emerald-500" />
                        <span className="text-muted-foreground font-bold uppercase tracking-wider">{t("statCards.down")}</span>
                    </div>
                </div>
            </div>

            {/* Summary stats */}
            <div className="grid grid-cols-3 gap-3 mb-4">
                <div className="flex flex-col">
                    <span className="text-[11px] uppercase font-bold text-muted-foreground/60 tracking-wider">{t("statCards.upload")}</span>
                    <span className="text-sm font-bold font-mono text-blue-400">{formatBytes(totals.uplink)}</span>
                </div>
                <div className="flex flex-col">
                    <span className="text-[11px] uppercase font-bold text-muted-foreground/60 tracking-wider">{t("statCards.download")}</span>
                    <span className="text-sm font-bold font-mono text-emerald-400">{formatBytes(totals.downlink)}</span>
                </div>
                <div className="flex flex-col">
                    <span className="text-[11px] uppercase font-bold text-muted-foreground/60 tracking-wider">{t("statCards.total")}</span>
                    <span className="text-sm font-bold font-mono">{formatBytes(totals.total)}</span>
                </div>
            </div>

            {/* Chart */}
            <div className="flex-1 min-h-0">
                {chartData.length === 0 && !isLoading ? (
                    <div className="flex items-center justify-center h-full text-muted-foreground/50 text-sm">
                        {t("trafficChart.noData")}
                    </div>
                ) : (
                    <ResponsiveContainer width="100%" height="100%" className="[direction:ltr]">
                        <BarChart data={chartData} margin={{ top: 5, right: 5, left: 0, bottom: 5 }}>
                            <defs>
                                <linearGradient id="bar-gradient-up" x1="0" y1="0" x2="0" y2="1">
                                    <stop offset="0%" stopColor={c.info} stopOpacity={0.9} />
                                    <stop offset="100%" stopColor={c.info} stopOpacity={0.5} />
                                </linearGradient>
                                <linearGradient id="bar-gradient-down" x1="0" y1="0" x2="0" y2="1">
                                    <stop offset="0%" stopColor={c.success} stopOpacity={0.9} />
                                    <stop offset="100%" stopColor={c.success} stopOpacity={0.5} />
                                </linearGradient>
                            </defs>
                            <CartesianGrid
                                vertical={false}
                                stroke={c.grid}
                                strokeDasharray="3 3"
                            />
                            <XAxis
                                dataKey="date"
                                axisLine={false}
                                tickLine={false}
                                tick={{ fontSize: 11, fill: c.axis }}
                                interval={period === 30 ? 4 : 0}
                            />
                            <YAxis
                                tickFormatter={formatTrafficAxis}
                                width={54}
                                tick={{ fontSize: 11, fill: c.axis }}
                                axisLine={false}
                                tickLine={false}
                            />
                            <Tooltip
                                contentStyle={{ ...tooltipContentStyle(c), backdropFilter: "blur(8px)" }}
                                itemStyle={{ fontSize: "13px", fontWeight: 600, padding: "2px 0" }}
                                labelStyle={{ color: c.tooltipLabel, fontSize: "11px", marginBottom: "8px" }}
                                formatter={(value, name) => [formatBytes(Number(value)), String(name ?? "")]}
                                cursor={{ fill: "rgba(255,255,255,0.03)" }}
                            />
                            <Bar
                                dataKey="uplink"
                                stackId="traffic"
                                fill="url(#bar-gradient-up)"
                                radius={[0, 0, 0, 0]}
                                name={t("statCards.upload")}
                            />
                            <Bar
                                dataKey="downlink"
                                stackId="traffic"
                                fill="url(#bar-gradient-down)"
                                radius={[3, 3, 0, 0]}
                                name={t("statCards.download")}
                            />
                        </BarChart>
                    </ResponsiveContainer>
                )}
            </div>
        </div>
    )
}
