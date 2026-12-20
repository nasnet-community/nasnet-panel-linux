import { useTranslation } from "react-i18next"
import { cn } from "@/lib/utils"
import { Checkbox } from "@/components/ui/checkbox"
import { OUTBOUND_GRID } from "./outbound-grid"
import { SortableHead, PlainHead, type SortDir } from "./sortable-head"

export type OutboundSortField = "name" | "usage" | "traffic" | "test"

interface OutboundListHeaderProps {
    allSelected: boolean
    someSelected: boolean
    onToggleAll: () => void
    sortField: OutboundSortField | null
    sortDir: SortDir
    onSort: (field: OutboundSortField) => void
}

export function OutboundListHeader({
    allSelected, someSelected, onToggleAll, sortField, sortDir, onSort,
}: OutboundListHeaderProps) {
    const { t } = useTranslation("nodeNet")
    const sort = { sortField, sortDir, onSort }
    return (
        <div className={cn(OUTBOUND_GRID, "h-9 ps-2 pe-3 bg-muted/50 rounded-t-xl")}>
            <span />
            <Checkbox
                checked={allSelected ? true : someSelected ? "indeterminate" : false}
                onCheckedChange={onToggleAll}
                aria-label={t("config.selectAllOutbounds")}
            />
            <span />
            <SortableHead field="name" {...sort}>{t("listHeader.name")}</SortableHead>
            <PlainHead>{t("listHeader.protocol")}</PlainHead>
            <SortableHead field="usage" align="right" {...sort}>{t("listHeader.usedBy")}</SortableHead>
            <SortableHead field="traffic" align="right" {...sort}>{t("listHeader.traffic")}</SortableHead>
            <SortableHead field="test" align="right" {...sort}>{t("listHeader.test")}</SortableHead>
            <span />
        </div>
    )
}
