import { useTranslation } from "react-i18next"
import { Lock } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import type { StarlinkDevice, StarlinkStatus } from "@/lib/types"
import { enumLabel, formatUptime, rateLimitLabel } from "./starlink-helpers"
import { KeyValue, StarlinkCard, T } from "./starlink-ui"

interface StarlinkDeviceCardProps {
    status: StarlinkStatus
    /** Undefined for legacy agents or while loading — the card falls back to status fields. */
    device?: StarlinkDevice
}

// cady is left out: dishes that do not report it send false, which read as a fault.
const READY_ORDER = ["scp", "l1l2", "xphy", "aap", "rf"] as const

function minutesToClock(m: number): string {
    return `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`
}

export function StarlinkDeviceCard({ status, device }: StarlinkDeviceCardProps) {
    const { t } = useTranslation("starlink")
    const cfg = device?.config
    const dl = rateLimitLabel(status.dl_bandwidth_restricted_reason)
    const ul = rateLimitLabel(status.ul_bandwidth_restricted_reason)
    const ready = status.ready_states

    return (
        <StarlinkCard title={t("device.title")}>
            <div className="flex flex-col gap-2">
                <KeyValue label={t("device.hardware")}>{status.hardware_version || "—"}</KeyValue>
                <KeyValue label={t("device.firmware")}><span className="font-mono text-[12px]">{status.software_version || "—"}</span></KeyValue>
                {device?.id && <KeyValue label={t("device.dishId")}><span className="font-mono text-[12px]">{device.id}</span></KeyValue>}
                <KeyValue label={t("device.uptime")}>{t("device.uptimeBoots", { uptime: formatUptime(status.uptime_s), count: status.boot_count })}</KeyValue>
                {status.country_code && <KeyValue label={t("device.country")}>{status.country_code}</KeyValue>}
                {device && (
                    <KeyValue label={t("device.selfTest")}>
                        <Badge variant="outline" className={`px-2 py-0 text-[12px] ${
                            device.hardware_self_test === "PASSED" ? "border-emerald-400/30 text-emerald-400"
                                : device.hardware_self_test === "FAILED" ? "border-red-400/30 text-red-400"
                                    : "text-muted-foreground"}`}>
                            {enumLabel(device.hardware_self_test)}
                        </Badge>
                    </KeyValue>
                )}
            </div>

            <div className="flex flex-col gap-2 border-t border-border pt-3">
                {ready && (
                    <div className="flex items-center justify-between gap-3 text-xs leading-4">
                        <span className="text-muted-foreground">{t("device.ready")}</span>
                        <span className="flex flex-wrap justify-end gap-1">
                            {READY_ORDER.filter((k) => k in ready).map((k) => (
                                <span key={k} className={`rounded px-1.5 py-0.5 font-mono text-[11px] uppercase ${ready[k] ? "bg-emerald-500/10 text-emerald-300" : "bg-red-500/10 text-red-300"}`}>{k}</span>
                            ))}
                        </span>
                    </div>
                )}
                <KeyValue label={t("device.gps")}>
                    {status.gps_inhibited
                        ? <span className="text-amber-400">{t("device.gpsInhibited")}</span>
                        : status.gps_valid ? t("device.sats", { count: status.gps_sats }) : <span className="text-red-400">{t("device.noFix")}</span>}
                </KeyValue>
                <KeyValue label={t("device.ethernet")}>
                    {status.eth_speed_mbps >= 1000 ? `${(status.eth_speed_mbps / 1000).toFixed(0)} Gbps` : `${status.eth_speed_mbps} Mbps`}
                </KeyValue>
                <KeyValue label={t("device.service")}>{enumLabel(status.mobility_class)} · {enumLabel(status.class_of_service)}</KeyValue>
                <KeyValue label={t("device.bandwidth")}>
                    {dl || ul ? <span className="text-amber-400">{t("device.capped")}{dl ? ` ↓ ${dl}` : ""}{ul ? ` ↑ ${ul}` : ""}</span> : t("device.noCap")}
                </KeyValue>
                {status.disablement_code && status.disablement_code !== "OKAY" && (
                    <KeyValue label={t("device.disablement")}><span className="text-red-400">{enumLabel(status.disablement_code)}</span></KeyValue>
                )}
                <KeyValue label={t("device.cellSatGw")}>
                    {status.context_locked ? <Locked /> : status.cell_id ? `${status.cell_id} / ${status.satellite_id} / ${status.gateway_id}` : "—"}
                </KeyValue>
                <KeyValue label={t("device.location")}>
                    {status.location_locked ? <Locked /> : status.latitude || status.longitude
                        ? `${status.latitude.toFixed(4)}, ${status.longitude.toFixed(4)}` : "—"}
                </KeyValue>
                {(status.context_locked || status.location_locked) && (
                    <p className={`${T.meta} text-end`}>{t("device.unlockHint")}</p>
                )}
            </div>

            {cfg && (
                <div className="flex flex-col gap-2 border-t border-border pt-3">
                    <p className={T.eyebrow}>{t("device.config")} <span className="normal-case tracking-normal">{t("device.configHint")}</span></p>
                    <KeyValue label={t("device.powerSave")}>
                        {cfg.power_save_mode
                            ? t("device.powerSaveWindow", { start: minutesToClock(cfg.power_save_start_minutes), hours: Math.round(cfg.power_save_duration_minutes / 60 * 10) / 10 })
                            : t("device.off")}
                    </KeyValue>
                    <KeyValue label={t("device.snowMelt")}>{enumLabel(cfg.snow_melt_mode)}</KeyValue>
                    <KeyValue label={t("device.updates")}>
                        {t("device.rebootAt", { time: `${String(cfg.swupdate_reboot_hour).padStart(2, "0")}:00` })}{cfg.swupdate_three_day_deferral ? t("device.deferral") : ""}
                    </KeyValue>
                    <KeyValue label={t("device.levelMode")}>{enumLabel(cfg.level_dish_mode)}</KeyValue>
                    <KeyValue label={t("device.localLocation")}>{cfg.location_request_mode === "LOCAL" ? t("device.allowed") : t("device.off")}</KeyValue>
                </div>
            )}
        </StarlinkCard>
    )
}

function Locked() {
    const { t } = useTranslation("starlink")
    return (
        <span className="inline-flex items-center gap-1 text-muted-foreground">
            <Lock className="h-3 w-3" aria-hidden /> {t("device.locked")}
        </span>
    )
}
