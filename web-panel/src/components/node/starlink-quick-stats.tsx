import { useTranslation } from "react-i18next"
import { useStarlinkStatus } from "@/lib/queries/use-starlink"
import { T } from "./node-ui"
import { OverviewCard, RowDivider, StatRow } from "./overview/overview-card"

interface StarlinkQuickStatsProps {
    nodeId: number
    isOnline: boolean
    variant: "signal" | "throughput"
    onNavigate: () => void
    /** Phone layout: three rows, short labels. */
    compact?: boolean
}

export function StarlinkQuickStats({ nodeId, isOnline, variant, onNavigate, compact }: StarlinkQuickStatsProps) {
    const { t } = useTranslation("starlink")
    const { data: status } = useStarlinkStatus(nodeId, isOnline)
    const title = variant === "signal"
        ? (compact ? "Starlink" : t("quickStats.signal"))
        : (compact ? t("quickStats.dishSpeed") : t("quickStats.throughput"))
    const card = (children: React.ReactNode) => (
        <OverviewCard title={title} glow={variant === "signal" ? "sky" : "teal"} onOpen={onNavigate} openLabel={t("quickStats.openLabel", { title })}>
            {children}
        </OverviewCard>
    )

    if (!isOnline) {
        return card(
            <p className={T.meta}>
                {variant === "signal" ? t("quickStats.offlineSignal") : t("quickStats.offline")}
            </p>,
        )
    }
    if (!status) return card(<p className={T.meta}>{t("quickStats.reading")}</p>)
    if (!status.available) return card(<p className="text-sm font-medium text-red-400">{t("dishUnreachable")}</p>)

    if (variant === "signal") {
        const alertCount = [
            status.alert_thermal_shutdown,
            status.alert_thermal_throttle,
            status.alert_motors_stuck,
            status.alert_no_ethernet_link,
            status.alert_is_heating,
            status.alert_slow_ethernet,
            status.alert_power_save_idle,
            status.alert_mast_not_near_vertical,
            status.alert_roaming,
            status.alert_unexpected_location,
            status.alert_install_pending,
        ].filter(Boolean).length
        return card(
            <div>
                <StatRow label={t("metric.latency")}>{status.pop_ping_latency_ms.toFixed(0)} ms</StatRow>
                <StatRow label={compact ? t("quickStats.drops") : t("metric.dropRate")}>{(status.pop_ping_drop_rate * 100).toFixed(1)}%</StatRow>
                {!compact && <RowDivider />}
                <StatRow label={compact ? t("quickStats.obstructed") : t("metric.obstruction")}>{(status.obstruction_fraction * 100).toFixed(1)}%</StatRow>
                {!compact && (
                    <StatRow label={t("quickStats.dishAlerts")}>
                        {alertCount > 0 ? <span className="text-red-400">{alertCount}</span> : <span className="font-medium text-muted-foreground">{t("quickStats.none")}</span>}
                    </StatRow>
                )}
            </div>,
        )
    }

    return card(
        <div>
            <StatRow label={compact ? t("quickStats.down") : t("metric.download")}>{(status.downlink_throughput_bps / 1_000_000).toFixed(0)} Mbps</StatRow>
            <StatRow label={compact ? t("quickStats.up") : t("metric.upload")}>{(status.uplink_throughput_bps / 1_000_000).toFixed(0)} Mbps</StatRow>
            {!compact && <RowDivider />}
            <StatRow label={t("device.ethernet")}>
                {status.eth_speed_mbps >= 1000 ? `${(status.eth_speed_mbps / 1000).toFixed(0)} Gbps` : `${status.eth_speed_mbps} Mbps`}
            </StatRow>
        </div>,
    )
}
