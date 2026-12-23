import { useState, useMemo, useEffect } from "react"
import { useTranslation } from "react-i18next"
import { dateLocale, intlLocale } from "@/i18n/format"
import { Calendar as CalendarIcon, Infinity as InfinityIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Calendar } from "@/components/ui/calendar"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import { format } from "date-fns"
import { cn, formatBytes } from "@/lib/utils"
import { BANDWIDTH_OPTIONS } from "@/lib/types"
import type { Subscription } from "@/lib/types"
import type { SubscriptionDerived } from "@/lib/subscription-derived"
import { SectionHeader } from "./section-header"

interface LimitsSectionProps {
    subscription: Subscription
    derived: SubscriptionDerived
    onExtend: (days: number) => void
    onSetExpiry: (endDateISO: string | null, unlimited?: boolean) => void
    onSetDataLimit: (limitGb: number | null) => void
    onSetBandwidth: (limitMbps: number | null) => void
    onSetMaxDevices: (maxDevices: number) => void
    mutationsPending: {
        extend: boolean
        setExpiry: boolean
        setDataLimit: boolean
        setBandwidth: boolean
        setMaxDevices: boolean
    }
}

/**
 * Converts a user-picked date to an RFC3339 timestamp at end-of-day in the
 * admin's local timezone. Prevents the "expires 12h early" bug caused by
 * sending a bare YYYY-MM-DD that the server interprets as UTC midnight.
 */
function endOfDayLocalISO(d: Date): string {
    // date-fns `xxx` token emits e.g. "+09:00"; "XXX" emits "Z" for UTC.
    return format(new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59), "yyyy-MM-dd'T'HH:mm:ssxxx")
}

export function LimitsSection({
    subscription,
    derived,
    onExtend,
    onSetExpiry,
    onSetDataLimit,
    onSetBandwidth,
    onSetMaxDevices,
    mutationsPending,
}: LimitsSectionProps) {
    const { t } = useTranslation("subscriptions")
    const [presetsOpen, setPresetsOpen] = useState(false)
    const [expiry, setExpiry] = useState<Date | undefined>(derived.effectiveEndDate ? new Date(derived.effectiveEndDate) : undefined)
    const [dataLimitGb, setDataLimitGb] = useState<string>(
        subscription.is_data_limit_custom && subscription.custom_data_limit != null
            ? (subscription.custom_data_limit / 1_073_741_824).toString()
            : "",
    )
    const [bwLimit, setBwLimit] = useState<string>(String(derived.effectiveBandwidth))
    // sub.max_devices: 0 = inherit plan, >0 = explicit per-sub override.
    const [maxDevices, setMaxDevices] = useState<string>(
        subscription.max_devices && subscription.max_devices > 0 ? String(subscription.max_devices) : "",
    )

    // Resync when server values change (e.g. user reopens the sheet for a different sub)
    useEffect(() => {
        setExpiry(derived.effectiveEndDate ? new Date(derived.effectiveEndDate) : undefined)
        setDataLimitGb(
            subscription.is_data_limit_custom && subscription.custom_data_limit != null
                ? (subscription.custom_data_limit / 1_073_741_824).toString()
                : "",
        )
        setBwLimit(String(derived.effectiveBandwidth))
        setMaxDevices(subscription.max_devices && subscription.max_devices > 0 ? String(subscription.max_devices) : "")
    }, [
        subscription.id,
        subscription.is_data_limit_custom,
        subscription.custom_data_limit,
        subscription.max_devices,
        derived.effectiveBandwidth,
        derived.effectiveEndDate,
    ])

    const today = useMemo(() => new Date(), [])
    const calendarModifiers = useMemo(() => {
        if (!expiry) return {}
        const now = new Date()
        now.setHours(0, 0, 0, 0)
        const exp = new Date(expiry)
        exp.setHours(0, 0, 0, 0)
        const activeRange: Date[] = []
        if (exp > now) {
            const maxDays = 365
            const cursor = new Date(now)
            cursor.setDate(cursor.getDate() + 1)
            let count = 0
            while (cursor < exp && count < maxDays) {
                activeRange.push(new Date(cursor))
                cursor.setDate(cursor.getDate() + 1)
                count++
            }
        }
        return { expiry: exp, activeRange }
    }, [expiry])

    const currentDataLimitGb = derived.effectiveDataLimit > 0 ? derived.effectiveDataLimit / 1_073_741_824 : 0
    const dataLimitDraftNum = dataLimitGb ? parseFloat(dataLimitGb) : null
    const dataLimitDirty = dataLimitDraftNum != null && Number.isFinite(dataLimitDraftNum) && dataLimitDraftNum !== currentDataLimitGb

    return (
        // Expiration, Data limit and Device limit side by side; stacked on phones.
        <div className="grid gap-3 sm:grid-cols-3">
            {/* Extend Duration — simplified to two paths (quick buttons + calendar) */}
            <div className="space-y-2 rounded-lg border p-3">
                <SectionHeader
                    tone="default"
                    right={
                        // Presets: add 7, 30, 90 or 180 days to the current end date.
                        <Popover open={presetsOpen} onOpenChange={setPresetsOpen}>
                            <PopoverTrigger asChild>
                                <button type="button" className="text-xs font-medium text-primary hover:underline">
                                    {t("limits.presets")}
                                </button>
                            </PopoverTrigger>
                            <PopoverContent align="end" className="w-56 space-y-2 p-3">
                                <p className="text-xs text-muted-foreground">{t("limits.presetsHint")}</p>
                                <div className="grid grid-cols-4 gap-1.5">
                                    {[7, 30, 90, 180].map((d) => (
                                        <Button
                                            key={d}
                                            variant="outline"
                                            size="sm"
                                            className="h-auto flex-col gap-0 px-1 py-1.5 leading-tight"
                                            disabled={mutationsPending.extend}
                                            aria-label={t("limits.addDays", { count: d })}
                                            onClick={() => {
                                                onExtend(d)
                                                setPresetsOpen(false)
                                            }}
                                        >
                                            <span className="text-sm font-semibold tabular-nums">+{d.toLocaleString(intlLocale())}</span>
                                            <span className="text-[10px] font-normal text-muted-foreground">{t("limits.daysUnit", { count: d })}</span>
                                        </Button>
                                    ))}
                                </div>
                            </PopoverContent>
                        </Popover>
                    }
                >
                    {t("limits.expiration")}
                </SectionHeader>
                <div className="flex">
                    <Popover>
                        <PopoverTrigger asChild>
                            <Button
                                variant="outline"
                                size="sm"
                                className={cn("min-w-32 flex-1 h-7 text-xs justify-start font-normal", !expiry && "text-muted-foreground")}
                            >
                                <CalendarIcon className="w-3 h-3 me-1.5" />
                                {expiry ? format(expiry, "MMM d, yyyy", { locale: dateLocale() }) : t("limits.pickDate")}
                            </Button>
                        </PopoverTrigger>
                        <PopoverContent className="w-auto p-0" align="start">
                            {!derived.isUnlimitedExpiry && expiry && (
                                <div className="flex items-center justify-between gap-3 px-3 pt-3 pb-1 text-xs">
                                    <div className="flex flex-col items-start">
                                        <span className="text-muted-foreground">{t("limits.today")}</span>
                                        <span className="font-semibold text-foreground">
                                            {format(today, "MMM d", { locale: dateLocale() })}
                                        </span>
                                    </div>
                                    <div
                                        className={cn(
                                            "px-2.5 py-0.5 rounded-full font-bold text-[12px]",
                                            derived.daysRemaining > 7
                                                ? "bg-emerald-500/15 text-emerald-500"
                                                : derived.daysRemaining > 3
                                                  ? "bg-amber-500/15 text-amber-500"
                                                  : "bg-red-500/15 text-red-500",
                                        )}
                                    >
                                        {t("limits.daysLeft", {
                                            count: Math.max(0, derived.daysRemaining),
                                        })}
                                    </div>
                                    <div className="flex flex-col items-end">
                                        <span className="text-muted-foreground">{t("table.expires")}</span>
                                        <span className="font-semibold text-foreground">
                                            {format(expiry, "MMM d", { locale: dateLocale() })}
                                        </span>
                                    </div>
                                </div>
                            )}
                            {derived.isUnlimitedExpiry && (
                                <div className="flex items-center justify-center gap-2 px-3 pt-3 pb-1 text-xs">
                                    <InfinityIcon className="w-3.5 h-3.5 text-muted-foreground" />
                                    <span className="text-muted-foreground font-medium">{t("limits.noExpirySet")}</span>
                                </div>
                            )}
                            <Calendar
                                mode="single"
                                selected={expiry}
                                onSelect={setExpiry}
                                defaultMonth={expiry}
                                today={today}
                                modifiers={calendarModifiers}
                                modifiersClassNames={{
                                    expiry: "!bg-red-500/20 !text-red-400 !font-bold rounded-md",
                                    activeRange: "!bg-blue-500/10 !text-blue-300 rounded-sm",
                                }}
                                classNames={{
                                    today: "ring-2 ring-blue-500 rounded-md text-blue-400 font-semibold",
                                }}
                            />
                        </PopoverContent>
                    </Popover>
                </div>
                {/* On its own line like the other boxes: Apply in black, Unlimited in white. */}
                <div className="flex gap-2">
                    <Button
                        size="sm"
                        className="h-7 flex-1 text-xs"
                        onClick={() => onSetExpiry(expiry ? endOfDayLocalISO(expiry) : null)}
                        disabled={mutationsPending.setExpiry || !expiry}
                    >
                        {t("actions.apply")}
                    </Button>
                    <TooltipProvider delayDuration={200}>
                        <Tooltip>
                            <TooltipTrigger asChild>
                                {/* The span keeps the tooltip working while the button is disabled. */}
                                <span tabIndex={derived.isUnlimitedExpiry ? 0 : -1} className="inline-flex">
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        className="h-7 text-xs"
                                        onClick={() => onSetExpiry(null, true)}
                                        disabled={mutationsPending.setExpiry || derived.isUnlimitedExpiry}
                                        aria-label={t("limits.setUnlimitedExpiry")}
                                    >
                                        <InfinityIcon className="w-3.5 h-3.5" />
                                    </Button>
                                </span>
                            </TooltipTrigger>
                            <TooltipContent side="bottom" className="max-w-56">
                                <p className="font-medium">{t("limits.setUnlimitedExpiry")}</p>
                                <p className="opacity-80">
                                    {derived.isUnlimitedExpiry ? t("limits.unlimitedAlready") : t("limits.unlimitedHint")}
                                </p>
                            </TooltipContent>
                        </Tooltip>
                    </TooltipProvider>
                </div>
            </div>

            {/* Data Limit Override */}
            <div className="space-y-1.5 rounded-lg border p-3">
                <SectionHeader tone="default">{t("actions.dataLimit")}</SectionHeader>
                <div className="flex gap-2 items-center">
                    <Input
                        type="number"
                        step="0.1"
                        min="0"
                        placeholder={formatBytes(subscription.data_limit)}
                        value={dataLimitGb}
                        onChange={(e) => setDataLimitGb(e.target.value)}
                        className={cn("flex-1 h-7 text-sm", dataLimitDirty && "border-amber-500/70 bg-amber-500/10")}
                        aria-label={t("limits.customDataLimitAria")}
                    />
                    <span className="text-xs text-muted-foreground">GB</span>
                </div>
                <Button
                    size="sm"
                    className="h-7 w-full"
                    onClick={() => {
                        if (!dataLimitGb) {
                            onSetDataLimit(null)
                            return
                        }
                        const val = parseFloat(dataLimitGb)
                        if (!Number.isFinite(val) || val < 0) return
                        onSetDataLimit(val)
                    }}
                    disabled={mutationsPending.setDataLimit}
                >
                    {t("actions.apply")}
                </Button>
                {dataLimitDraftNum != null && Number.isFinite(dataLimitDraftNum) && dataLimitDraftNum !== currentDataLimitGb && (
                    <p className="text-[11px]">
                        <span className="text-muted-foreground">
                            {currentDataLimitGb > 0 ? `${currentDataLimitGb} GB` : t("usage.unlimited")}
                        </span>
                        <span className="text-muted-foreground mx-1 inline-block rtl:-scale-x-100">→</span>
                        <span className="text-foreground font-medium">
                            {dataLimitDraftNum === 0 ? t("usage.unlimited") : `${dataLimitDraftNum} GB`}
                        </span>
                        {currentDataLimitGb > 0 && dataLimitDraftNum > 0 && (
                            <span
                                className={cn(
                                    "ms-1 font-medium",
                                    dataLimitDraftNum - currentDataLimitGb > 0 ? "text-emerald-500" : "text-red-500",
                                )}
                            >
                                ({dataLimitDraftNum - currentDataLimitGb > 0 ? "+" : ""}
                                {(dataLimitDraftNum - currentDataLimitGb).toFixed(1)} GB)
                            </span>
                        )}
                    </p>
                )}
                <p className="text-[11px] text-muted-foreground">
                    {t("limits.dataLimitHint")}
                    {subscription.is_data_limit_custom && <span className="text-amber-500 ms-1">{t("limits.customOverrideActive")}</span>}
                </p>
            </div>

            {/*  Speed limit feature - disabled
            <Separator />

            <div className="space-y-1.5">
                <SectionHeader tone="default">Speed Limit</SectionHeader>
                <div className="flex gap-2 items-center">
                    <select
                        value={bwLimit}
                        onChange={(e) => setBwLimit(e.target.value)}
                        className="flex-1 h-7 rounded-md border border-border bg-surface-alt px-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        aria-label="Speed limit"
                    >
                        {BANDWIDTH_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>{opt.label}</option>
                        ))}
                    </select>
                    <Button
                        size="sm"
                        className="h-7"
                        onClick={() => {
                            const val = parseInt(bwLimit)
                            onSetBandwidth(Number.isFinite(val) ? val : null)
                        }}
                        disabled={mutationsPending.setBandwidth}
                    >
                        Apply
                    </Button>
                    <button
                        type="button"
                        onClick={() => onSetBandwidth(null)}
                        disabled={mutationsPending.setBandwidth}
                        className="text-xs text-muted-foreground hover:text-foreground transition-colors"
                        title="Reset"
                    >
                        Reset
                    </button>
                </div>
                <p className="text-[11px] text-muted-foreground">
                    0 = unlimited.
                    {subscription.is_bandwidth_custom && (
                        <span className="text-amber-500 ms-1">(custom override active)</span>
                    )}{" "}
                    Shared by everyone on this speed on a node.
                </p>
            </div>
            */}

            {/* Device Limit Override (WireGuard) */}
            <div className="space-y-1.5 rounded-lg border p-3">
                <SectionHeader tone="default">{t("limits.deviceLimit")}</SectionHeader>
                <div className="flex gap-2 items-center">
                    <Input
                        type="number"
                        step="1"
                        min="0"
                        placeholder={t("limits.zeroUnlimited")}
                        value={maxDevices}
                        onChange={(e) => setMaxDevices(e.target.value)}
                        className="flex-1 h-7 text-sm"
                        aria-label={t("limits.deviceLimitAria")}
                    />
                    <span className="text-xs text-muted-foreground">{t("limits.devices")}</span>
                </div>
                <div className="flex gap-2">
                    <Button
                        size="sm"
                        className="h-7 flex-1"
                        onClick={() => {
                            if (!maxDevices) {
                                onSetMaxDevices(0)
                                return
                            }
                            const val = parseInt(maxDevices)
                            if (!Number.isFinite(val) || val < 0) return
                            onSetMaxDevices(val)
                        }}
                        disabled={mutationsPending.setMaxDevices}
                    >
                        {t("actions.apply")}
                    </Button>
                    <Button
                        variant="outline"
                        size="sm"
                        className="h-7 text-xs"
                        onClick={() => {
                            setMaxDevices("")
                            onSetMaxDevices(0)
                        }}
                        disabled={mutationsPending.setMaxDevices}
                    >
                        {t("actions.reset")}
                    </Button>
                </div>
            </div>
        </div>
    )
}
