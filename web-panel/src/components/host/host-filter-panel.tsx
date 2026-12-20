import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { Search, X } from "lucide-react"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { FilterChoice, FilterGroup, FiltersMenu } from "@/components/shared/filters-menu"
import { useHostsStore } from "@/store/hosts-store"
import type { Inbound, Node } from "@/lib/types"

interface HostFilterPanelProps {
    nodes?: Node[]
    inbounds?: Inbound[]
    hostTags: string[]
}

/** The Hosts search box and one Filters dropdown with every filter. */
export function HostFilterPanel({ nodes, inbounds, hostTags }: HostFilterPanelProps) {
    const { t } = useTranslation("nodes")
    const {
        statusFilter, setStatusFilter,
        hostType, setHostType,
        search, setSearch,
        nodeFilter, setNodeFilter,
        inboundFilter, setInboundFilter,
        tagFilter, setTagFilter,
    } = useHostsStore()

    // Search as you type, a moment after the last key.
    const [searchInput, setSearchInput] = useState(search)
    useEffect(() => {
        if (searchInput === search) return
        const id = setTimeout(() => setSearch(searchInput), 300)
        return () => clearTimeout(id)
    }, [searchInput, search, setSearch])

    const active = [
        hostType !== "all",
        nodeFilter !== "all",
        inboundFilter !== "all",
        tagFilter !== "all",
        statusFilter !== "all",
    ].filter(Boolean).length

    const clearFilters = () => {
        setHostType("all")
        setNodeFilter("all")
        setInboundFilter("all")
        setTagFilter("all")
        setStatusFilter("all")
    }

    const pick = (label: string, value: string, onChange: (v: string) => void, allLabel: string, options: { value: string; label: string }[]) => (
        <FilterGroup label={label}>
            <Select value={value} onValueChange={onChange}>
                <SelectTrigger aria-label={label} className="h-8 w-full text-sm">
                    <SelectValue placeholder={allLabel} />
                </SelectTrigger>
                <SelectContent>
                    <SelectItem value="all">{allLabel}</SelectItem>
                    {options.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
                </SelectContent>
            </Select>
        </FilterGroup>
    )

    return (
        <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-full sm:w-80">
                <Search className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                    value={searchInput}
                    onChange={(e) => setSearchInput(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && setSearch(searchInput)}
                    placeholder={t("filters.searchPlaceholder")}
                    aria-label={t("filters.searchPlaceholder")}
                    className="h-9 ps-9 pe-8"
                />
                {searchInput && (
                    <button
                        type="button"
                        onClick={() => { setSearchInput(""); setSearch("") }}
                        aria-label={t("filters.clearSearch")}
                        className="absolute end-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                    >
                        <X className="h-4 w-4" />
                    </button>
                )}
            </div>

            <FiltersMenu label={t("filters.filters")} active={active} clearLabel={t("filters.clearFilters")} onClear={clearFilters} contentClassName="w-80">
                <FilterChoice
                    label={t("filters.typeLabel")}
                    value={hostType}
                    onChange={(v) => setHostType(v as typeof hostType)}
                    options={(["all", "server", "info"] as const).map((v) => ({ value: v, label: t(`filters.type.${v}`) }))}
                />
                <FilterChoice
                    label={t("filters.statusLabel")}
                    value={statusFilter}
                    onChange={(v) => setStatusFilter(v as typeof statusFilter)}
                    options={(["all", "enabled", "disabled"] as const).map((v) => ({ value: v, label: t(`filters.status.${v}`) }))}
                />
                {pick(t("filters.nodeLabel"), nodeFilter, setNodeFilter, t("filters.allNodes"),
                    (nodes ?? []).map((n) => ({ value: String(n.id), label: n.name })))}
                {pick(t("filters.inboundLabel"), inboundFilter, setInboundFilter, t("filters.allInbounds"),
                    (inbounds ?? []).map((ib) => ({ value: String(ib.id), label: `${ib.tag} (:${ib.port})` })))}
                {hostTags.length > 0 && pick(t("filters.tagLabel"), tagFilter, setTagFilter, t("filters.allTags"),
                    hostTags.map((tag) => ({ value: tag, label: `#${tag}` })))}
            </FiltersMenu>
        </div>
    )
}
