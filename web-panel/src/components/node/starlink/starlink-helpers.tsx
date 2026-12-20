import i18n from "@/i18n"
import { ApiError } from "@/lib/api"
import type { StarlinkStatus, StarlinkDataPoint } from "@/lib/types"

// ─── Types ──────────────────────────────────────────────────────────

// KPI cards jump to the chart now, so only the sky and alerts drawers remain.
export type DrawerType = "sky" | "alerts" | null
export type TimeRange = "15m" | "1h" | "6h" | "24h" | "7d"

export interface AlertInfo {
    label: string
    severity: "critical" | "warning" | "info"
}

// ─── Time Range Helpers ─────────────────────────────────────────────

export const TIME_RANGE_CONFIG: Record<TimeRange, { label: string; limit: number; refetchInterval: number }> = {
    // 15m is the dish's own 1 s buffer (live endpoint), not the DB.
    "15m": { label: "15m", limit: 0, refetchInterval: 15_000 },
    "1h": { label: "1h", limit: 120, refetchInterval: 30_000 },
    "6h": { label: "6h", limit: 360, refetchInterval: 30_000 },
    "24h": { label: "24h", limit: 500, refetchInterval: 60_000 },
    "7d": { label: "7d", limit: 500, refetchInterval: 60_000 },
}

export type EventRange = "24h" | "7d" | "30d"
export const EVENT_RANGE_MS: Record<EventRange, number> = {
    "24h": 24 * 3600_000,
    "7d": 7 * 24 * 3600_000,
    "30d": 30 * 24 * 3600_000,
}

// ─── Formatters ─────────────────────────────────────────────────────

export function formatMbps(bps: number): string {
    const mbps = bps / 1_000_000
    if (mbps >= 100) return mbps.toFixed(0)
    if (mbps >= 10) return mbps.toFixed(1)
    return mbps.toFixed(2)
}

export function formatUptime(seconds: number): string {
    const days = Math.floor(seconds / 86400)
    const hours = Math.floor((seconds % 86400) / 3600)
    const mins = Math.floor((seconds % 3600) / 60)
    if (days > 0) return i18n.t("starlink:duration.dhm", { d: days, h: hours, m: mins })
    if (hours > 0) return i18n.t("starlink:duration.hm", { h: hours, m: mins })
    return i18n.t("starlink:duration.m", { m: mins })
}

// formatDurationSecs renders a span the way an operator reads it. The raw
// seconds the dish reports are fine for a machine and useless in a panel —
// "Avg prolonged interval 43200.0s" is 12h.
export function formatDurationSecs(seconds: number): string {
    if (!Number.isFinite(seconds) || seconds <= 0) return i18n.t("starlink:duration.s", { s: 0 })
    if (seconds < 60) return i18n.t("starlink:duration.s", { s: seconds < 10 ? seconds.toFixed(1) : Math.round(seconds) })
    const mins = Math.floor(seconds / 60)
    if (mins < 60) return i18n.t("starlink:duration.m", { m: mins })
    const hours = Math.floor(mins / 60)
    const remMins = mins % 60
    if (hours < 24) return remMins > 0 ? i18n.t("starlink:duration.hm", { h: hours, m: remMins }) : i18n.t("starlink:duration.h", { h: hours })
    const days = Math.floor(hours / 24)
    const remHours = hours % 24
    return remHours > 0 ? i18n.t("starlink:duration.dh", { d: days, h: remHours }) : i18n.t("starlink:duration.d", { d: days })
}

// ─── Trend Helpers ──────────────────────────────────────────────────
//
// A trend arrow is only meaningful once you know which direction is good.
// The tab used to colour every metric the same way — up amber, down emerald —
// so a download collapsing to a fifth of its average rendered reassuring
// green and an upload recovering rendered warning amber.

export type MetricPolarity = "lower-better" | "higher-better"

export interface TrendReading {
    tone: "good" | "bad" | "flat"
    deltaPct: number
    /**
     * True when the series average is too small for a percentage to carry
     * information. Drop rate sitting at a real 0.0% produced "-100% vs avg
     * 0.0%", which reads as a fault and is just arithmetic on noise.
     */
    steady: boolean
}

export function readTrend(
    values: number[],
    polarity: MetricPolarity,
    /** Average below which a percentage is noise rather than signal. */
    floor = 0,
): TrendReading {
    if (values.length < 2) return { tone: "flat", deltaPct: 0, steady: true }

    const last = values[values.length - 1]
    const avg = values.reduce((sum, v) => sum + v, 0) / values.length
    if (avg <= floor) return { tone: "flat", deltaPct: 0, steady: true }

    const deltaPct = ((last - avg) / avg) * 100
    if (Math.abs(deltaPct) < 2) return { tone: "flat", deltaPct, steady: false }

    const rising = deltaPct > 0
    const good = polarity === "higher-better" ? rising : !rising
    return { tone: good ? "good" : "bad", deltaPct, steady: false }
}

export function trendToneClass(tone: TrendReading["tone"]): string {
    switch (tone) {
        case "good": return "text-emerald-400"
        case "bad": return "text-amber-400"
        default: return "text-muted-foreground"
    }
}

export function seriesAverage(values: number[]): number {
    if (values.length === 0) return 0
    return values.reduce((sum, v) => sum + v, 0) / values.length
}

// ─── Color Helpers ──────────────────────────────────────────────────

export function latencyColor(ms: number): string {
    if (ms < 40) return "text-emerald-400"
    if (ms < 80) return "text-amber-400"
    return "text-red-400"
}

export function dropRateColor(rate: number): string {
    if (rate < 0.01) return "text-emerald-400"
    if (rate < 0.05) return "text-amber-400"
    return "text-red-400"
}

export function clearanceGaugeColor(pct: number): "emerald" | "amber" | "red" {
    if (pct >= 98) return "emerald"
    if (pct >= 90) return "amber"
    return "red"
}

export function healthDotColor(status: StarlinkStatus): "emerald" | "amber" | "red" {
    if (!status.available) return "red"
    const hasCritical = status.alert_thermal_shutdown || status.alert_motors_stuck || status.alert_no_ethernet_link
    if (hasCritical) return "red"
    const hasWarning = status.alert_thermal_throttle || status.alert_is_heating ||
        status.alert_slow_ethernet || status.alert_mast_not_near_vertical || status.currently_obstructed
    if (hasWarning) return "amber"
    return "emerald"
}

// ─── Obstruction Map Cell Classification ────────────────────────────
//
// `dish_get_obstruction_map` reports one float per sky cell: -1.0 for "never
// measured" and 0.0–1.0 for measured directions, where 1.0 is a clear line
// of sight and 0.0 is fully blocked. Firmware mostly emits the endpoints,
// but not only — the dish at 192.168.100.1 had ~100 cells at 0.1–0.9 among
// 4,800 measured (Sept 2026). Stats bucket a cell by which side of 0.5 it
// falls on; the map paints intermediate cells between red and white so a
// partly-blocked direction is not dressed up as either.

export type ObstructionCell = "clear" | "obstructed" | "nodata"

// The disc carries its own ground in both themes. Painting "clear" sky dark
// so it would show up on a white card inverted the reading — a 99%-clear sky
// came out as a near-black blob that looked like solid obstruction. Neutral
// near-black, like the app, rather than the old navy.
export const SKY_DISC_BG = "#09090b"

// Same three inks as the Starlink app: white for clear view, red for
// obstructions, faint grey for unmapped sky.
export const OBSTRUCTION_COLORS = {
    clear: "#f4f4f5",
    obstructed: "#ef3340",
    nodata: "rgba(255,255,255,0.2)",
} as const

const CLEAR_RGB = [244, 244, 245] as const
const OBSTRUCTED_RGB = [239, 51, 64] as const

export function classifyObstructionCell(v: number | null | undefined): ObstructionCell {
    if (v === null || v === undefined || Number.isNaN(v) || v < 0) return "nodata"
    return v < 0.5 ? "obstructed" : "clear"
}

/** Cell colour for the disc: red → white as the cell goes 0 → 1. */
export function obstructionCellColor(v: number | null | undefined): string {
    if (v === null || v === undefined || Number.isNaN(v) || v < 0) return OBSTRUCTION_COLORS.nodata
    if (v >= 1) return OBSTRUCTION_COLORS.clear
    if (v <= 0) return OBSTRUCTION_COLORS.obstructed
    const mix = (a: number, b: number) => Math.round(a + (b - a) * v)
    return `rgb(${mix(OBSTRUCTED_RGB[0], CLEAR_RGB[0])},${mix(OBSTRUCTED_RGB[1], CLEAR_RGB[1])},${mix(OBSTRUCTED_RGB[2], CLEAR_RGB[2])})`
}

// ─── Alignment Helpers ──────────────────────────────────────────────

// The attitude filter must be converged before the reported boresight
// azimuth is trustworthy — that's what gates rotating a dish-relative
// (FRAME_UT) obstruction map into compass coordinates.
export function isAttitudeConverged(state: string | undefined): boolean {
    return state === "FILTER_CONVERGED"
}

// Whether the reported boresight azimuth can be used to place compass
// points on the sky map. An older agent forwards the azimuth but not the
// filter state (the panel sees ""), and the dish's own app labels its map
// from that same azimuth — so absence is not a veto. Only an explicit
// unconverged / reset / faulted state is.
export function isHeadingTrusted(az: number | undefined, state: string | undefined): boolean {
    if (typeof az !== "number" || !Number.isFinite(az)) return false
    if (!state) return true
    return isAttitudeConverged(state)
}

// An agent older than the extended-alignment fields sends zeroes and an empty
// attitude state. A current agent always sends an enum name (the proto zero
// value stringifies to "FILTER_RESET"), so a non-empty state is the signal
// that uncertainty / desired-heading values are real rather than absent.
export function hasAlignmentTelemetry(status: { attitude_estimation_state?: string }): boolean {
    return !!status.attitude_estimation_state
}

export function attitudeStateLabel(state: string | undefined): string {
    switch (state) {
        case "FILTER_CONVERGED": return i18n.t("starlink:attitude.converged")
        case "FILTER_UNCONVERGED": return i18n.t("starlink:attitude.converging")
        case "FILTER_RESET": return i18n.t("starlink:attitude.reset")
        case "FILTER_FAULTED": return i18n.t("starlink:attitude.faulted")
        case "FILTER_INVALID": return i18n.t("starlink:attitude.invalid")
        default: return i18n.t("starlink:unknown")
    }
}

export function attitudeStateTone(state: string | undefined): "emerald" | "amber" | "red" {
    switch (state) {
        case "FILTER_CONVERGED": return "emerald"
        case "FILTER_UNCONVERGED":
        case "FILTER_RESET": return "amber"
        default: return "red"
    }
}

// ACTUATOR_STATE_IDLE → "Idle"
export function actuatorStateLabel(state: string | undefined): string {
    if (!state) return i18n.t("starlink:unknown")
    const bare = state.replace(/^ACTUATOR_STATE_/, "").replace(/_/g, " ").toLowerCase()
    return bare.charAt(0).toUpperCase() + bare.slice(1)
}

// Compass bearing → nearest 16-point cardinal name.
const COMPASS_POINTS = [
    "N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE",
    "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW",
]

export function bearingToCardinal(deg: number): string {
    const norm = ((deg % 360) + 360) % 360
    return COMPASS_POINTS[Math.round(norm / 22.5) % 16]
}

// ─── Alert Helpers ──────────────────────────────────────────────────

export function getActiveAlerts(status: StarlinkStatus): AlertInfo[] {
    const alerts: AlertInfo[] = []
    if (status.alert_thermal_shutdown) alerts.push({ label: i18n.t("starlink:alert.thermalShutdown"), severity: "critical" })
    if (status.alert_motors_stuck) alerts.push({ label: i18n.t("starlink:alert.motorsStuck"), severity: "critical" })
    if (status.alert_no_ethernet_link) alerts.push({ label: i18n.t("starlink:alert.noEthernetLink"), severity: "critical" })
    if (status.alert_thermal_throttle) alerts.push({ label: i18n.t("starlink:alert.thermalThrottle"), severity: "warning" })
    if (status.alert_is_heating) alerts.push({ label: i18n.t("starlink:alert.heating"), severity: "warning" })
    if (status.alert_slow_ethernet) alerts.push({ label: i18n.t("starlink:alert.slowEthernet"), severity: "warning" })
    if (status.alert_power_save_idle) alerts.push({ label: i18n.t("starlink:alert.powerSave"), severity: "warning" })
    if (status.alert_mast_not_near_vertical) alerts.push({ label: i18n.t("starlink:alert.mastMisaligned"), severity: "warning" })
    if (status.alert_roaming) alerts.push({ label: i18n.t("starlink:alert.roaming"), severity: "info" })
    if (status.alert_unexpected_location) alerts.push({ label: i18n.t("starlink:alert.unexpectedLocation"), severity: "info" })
    if (status.alert_install_pending) alerts.push({ label: i18n.t("starlink:alert.installPending"), severity: "info" })
    if (status.alert_dish_water_detected) alerts.push({ label: i18n.t("starlink:alert.waterDetected"), severity: "critical" })
    if (status.alert_power_supply_thermal_throttle) alerts.push({ label: i18n.t("starlink:alert.psuThermalThrottle"), severity: "warning" })
    if (status.alert_lower_signal_than_predicted) alerts.push({ label: i18n.t("starlink:alert.signalBelowPredicted"), severity: "warning" })
    if (status.alert_slow_ethernet_100) alerts.push({ label: i18n.t("starlink:alert.ethernet100"), severity: "warning" })
    if (status.alert_obstruction_map_reset) alerts.push({ label: i18n.t("starlink:alert.obstructionMapReset"), severity: "info" })
    return alerts
}

export function alertBadgeVariant(severity: "critical" | "warning" | "info") {
    switch (severity) {
        case "critical": return "danger" as const
        case "warning": return "outline" as const
        case "info": return "secondary" as const
    }
}

// Alert bitmask names in order (bit 0 = index 0)
const ALERT_NAMES = [
    "thermalShutdown", "thermalThrottle", "motorsStuck", "noEthernetLink",
    "heating", "slowEthernet", "powerSave", "mastMisaligned",
    "roaming", "unexpectedLocation", "installPending",
]

export interface AlertTimelineEntry {
    name: string
    startTime: string
    endTime: string | null // null = still active
}

export function buildAlertTimeline(history: StarlinkDataPoint[]): AlertTimelineEntry[] {
    if (history.length < 2) return []
    const sorted = [...history].sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime())
    const entries: AlertTimelineEntry[] = []
    const active = new Map<number, string>() // bit index -> start time

    for (const point of sorted) {
        for (let bit = 0; bit < ALERT_NAMES.length; bit++) {
            const isSet = (point.alert_flags & (1 << bit)) !== 0
            if (isSet && !active.has(bit)) {
                active.set(bit, point.created_at)
            } else if (!isSet && active.has(bit)) {
                entries.push({ name: i18n.t(`starlink:alert.${ALERT_NAMES[bit]}`), startTime: active.get(bit)!, endTime: point.created_at })
                active.delete(bit)
            }
        }
    }
    // Still-active alerts
    for (const [bit, startTime] of active) {
        entries.push({ name: i18n.t(`starlink:alert.${ALERT_NAMES[bit]}`), startTime, endTime: null })
    }
    return entries.sort((a, b) => new Date(b.startTime).getTime() - new Date(a.startTime).getTime())
}


// ─── Enum labels ────────────────────────────────────────────────────

/** SNOW_AUTO → "Auto", LOC_NONE → "None"; prefix is stripped first. */
export function enumLabel(value: string | undefined, prefix = ""): string {
    if (!value) return i18n.t("starlink:unknown")
    const bare = value.replace(new RegExp(`^${prefix}`), "").replace(/^(SNOW|LOC|RATE_LIMIT)_/, "").replace(/_/g, " ").toLowerCase()
    return bare.charAt(0).toUpperCase() + bare.slice(1)
}

/** null when the link is not capped. */
export function rateLimitLabel(reason: string | undefined): string | null {
    if (!reason || reason === "RATE_LIMIT_NO_LIMIT" || reason === "RATE_LIMIT_UNKNOWN") return null
    switch (reason) {
        case "RATE_LIMIT_POLICY_LIMIT": return i18n.t("starlink:rateLimit.policy")
        case "RATE_LIMIT_USER_CUSTOM_LIMIT": return i18n.t("starlink:rateLimit.custom")
        case "RATE_LIMIT_OVERAGE_LIMIT": return i18n.t("starlink:rateLimit.overage")
        case "RATE_LIMIT_LOW_SPEED_POLICY_LIMIT": return i18n.t("starlink:rateLimit.lowSpeed")
        default: return enumLabel(reason)
    }
}

// ─── Events ─────────────────────────────────────────────────────────

// Codes with a label under starlink:event.<code>.
const EVENT_LABELS = new Set([
    "OUTAGE_UNKNOWN",
    "OUTAGE_BOOTING",
    "OUTAGE_STOWED",
    "OUTAGE_THERMAL_SHUTDOWN",
    "OUTAGE_NO_SCHEDULE",
    "OUTAGE_NO_SATS",
    "OUTAGE_OBSTRUCTED",
    "OUTAGE_NO_DOWNLINK",
    "OUTAGE_NO_PINGS",
    "OUTAGE_SLEEPING",
    "OUTAGE_MOVING_WHILE_NOT_ALLOWED",
    "OUTAGE_SKY_SEARCH",
    "OUTAGE_INHIBIT_RF",
    "HIGH_DOWNLINK_PACKET_LOSS",
    "UT_ALERT_RAIN_SNR_PERSISTENTLY_LOW",
    "UT_ALERT_ETH_NO_LINK",
    "UT_ALERT_ETH_SLOW_LINK",
    "UT_ALERT_ETH_SLOW_LINK_100",
    "UT_ALERT_USER_REPORTED_ISSUE",
])

export function eventReasonLabel(reason: string): string {
    const bare = reason.replace(/^EVENT_REASON_/, "")
    return EVENT_LABELS.has(bare) ? i18n.t(`starlink:event.${bare}`) : enumLabel(bare)
}

export function isOutageReason(reason: string): boolean {
    return reason.startsWith("EVENT_REASON_OUTAGE_")
}

/** Dish severities: WARNING = outage, CAUTION = degraded, ADVISORY = info. */
export function eventSeverityTone(severity: string): "red" | "amber" | "blue" {
    if (severity === "EVENT_SEVERITY_WARNING") return "red"
    if (severity === "EVENT_SEVERITY_CAUTION") return "amber"
    return "blue"
}

// ─── API errors ─────────────────────────────────────────────────────

export function isAgentOutdated(err: unknown): boolean {
    return err instanceof ApiError && err.code === "STARLINK_AGENT_OUTDATED"
}

export function starlinkErrorMessage(err: unknown): string {
    if (err instanceof ApiError) {
        switch (err.code) {
            case "DISH_PERMISSION_DENIED": return i18n.t("starlink:errors.permissionDenied")
            case "DISH_UNSUPPORTED": return i18n.t("starlink:errors.unsupported")
            case "DISH_UNREACHABLE": return i18n.t("starlink:errors.unreachable")
            case "DISH_ERROR": return i18n.t("starlink:errors.dishError", { message: err.message.replace(/^dish:\s*/, "") })
            case "STARLINK_AGENT_OUTDATED": return i18n.t("starlink:errors.agentOutdated")
            case "STARLINK_CONFIRM_MISMATCH": return i18n.t("starlink:errors.confirmMismatch")
        }
        return err.message
    }
    return err instanceof Error ? err.message : i18n.t("starlink:errors.actionFailed")
}
