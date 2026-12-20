import { useTranslation } from "react-i18next"
import { ChevronDown, ListFilter } from "lucide-react"
import { Popover, PopoverContent, PopoverTrigger, ToggleGroup, ToggleGroupItem } from "@nasnet-community/ui"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import type { StatusFilter } from "@/store/subscriptions-store"

interface Counts { all: number; active: number; paused: number; expired: number; cancelled: number }

/** Status, source and usage filters in one dropdown; each group's options sit in one row. */
export function SubscriptionFiltersMenu({ status, onStatus, source, onSource, usage, onUsage, counts, onClear }: {
    status: StatusFilter
    onStatus: (status: StatusFilter) => void
    source: string
    onSource: (source: string) => void
    usage: string
    onUsage: (usage: string) => void
    counts?: Counts
    onClear: () => void
}) {
    const { t } = useTranslation("subscriptions")
    const active = [status !== "all", source !== "all", usage !== "all"].filter(Boolean).length
    const statuses: { value: StatusFilter; label: string; n?: number }[] = [
        { value: "all", label: t("filters.allStatuses"), n: counts?.all },
        { value: "active", label: t("pills.active"), n: counts?.active },
        { value: "paused", label: t("pills.paused"), n: counts?.paused },
        { value: "expired", label: t("pills.expired"), n: counts?.expired },
        { value: "cancelled", label: t("pills.cancelled"), n: counts?.cancelled },
    ]
    // One segmented row per group. Radix single toggle groups allow clearing
    // the choice; an empty value falls back to "all".
    const group = (label: string, value: string, onChange: (v: string) => void, options: { value: string; label: string; n?: number }[]) => (
        <div className="space-y-1.5">
            <p className="text-xs font-medium text-muted-foreground">{label}</p>
            <ToggleGroup type="single" size="sm" value={value} onValueChange={(v) => onChange(v || "all")} aria-label={label} className="flex-wrap">
                {options.map(o => (
                    <ToggleGroupItem key={o.value} value={o.value} className="gap-1.5">
                        {o.label}
                        {o.n !== undefined && <span className="text-xs tabular-nums text-muted-foreground">{o.n}</span>}
                    </ToggleGroupItem>
                ))}
            </ToggleGroup>
        </div>
    )

    return (
        <Popover>
            <PopoverTrigger asChild>
                <Button variant="outline" size="sm" className="h-9 gap-2">
                    <ListFilter className="h-4 w-4" />
                    {t("filters.title")}
                    {active > 0 && <Badge variant="danger" className="h-5 min-w-5 justify-center border-transparent bg-destructive px-1.5 text-[11px] text-white">{active}</Badge>}
                    <ChevronDown className="h-3.5 w-3.5 opacity-60" />
                </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-auto max-w-[calc(100vw-2rem)] space-y-4 p-4">
                {group(t("table.status"), status, (v) => onStatus(v as StatusFilter), statuses)}
                {group(t("filters.source"), source, onSource, [
                    { value: "all", label: t("filters.allSources") },
                    { value: "manual", label: t("filters.manual") },
                ])}
                {group(t("filters.usage"), usage, onUsage, [
                    { value: "all", label: t("filters.allUsage") },
                    { value: "false", label: t("filters.available") },
                    { value: "true", label: t("filters.exhausted") },
                ])}
                {active > 0 && (
                    <div className="border-t pt-3">
                        <Button variant="outline" size="sm" className="border-destructive/40 text-destructive-text hover:border-destructive hover:bg-destructive-soft hover:text-destructive-text" onClick={onClear}>{t("filters.clear")}</Button>
                    </div>
                )}
            </PopoverContent>
        </Popover>
    )
}
