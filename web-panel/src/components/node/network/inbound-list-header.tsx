import { useTranslation } from "react-i18next"
import { cn } from "@/lib/utils"
import { Checkbox } from "@/components/ui/checkbox"
import { INBOUND_GRID, EXPIRED_CELL } from "./inbound-grid"
import { SortableHead, PlainHead, type SortDir } from "./sortable-head"

export type { SortDir }
export type InboundSortField = "name" | "clients" | "traffic" | "expired"

interface InboundListHeaderProps {
    allSelected: boolean
    someSelected: boolean
    onToggleAll: () => void
    sortField: InboundSortField | null
    sortDir: SortDir
    onSort: (field: InboundSortField) => void
}

export function InboundListHeader({
    allSelected, someSelected, onToggleAll, sortField, sortDir, onSort,
}: InboundListHeaderProps) {
    const { t } = useTranslation("nodeNet")
    const sort = { sortField, sortDir, onSort }
    return (
        <div className={cn(INBOUND_GRID, "h-9 ps-2 pe-3 bg-muted/50 rounded-t-xl")}>
            <span />
            <Checkbox
                checked={allSelected ? true : someSelected ? "indeterminate" : false}
                onCheckedChange={onToggleAll}
                aria-label={t("config.selectAllInbounds")}
            />
            <span />
            <SortableHead field="name" {...sort}>{t("listHeader.name")}</SortableHead>
            <PlainHead>{t("listHeader.protocol")}</PlainHead>
            <SortableHead field="clients" align="right" {...sort}>{t("listHeader.clients")}</SortableHead>
            <SortableHead field="traffic" align="right" {...sort}>{t("listHeader.traffic")}</SortableHead>
            <div className={EXPIRED_CELL}>
                <SortableHead field="expired" align="right" {...sort}>{t("listHeader.expired")}</SortableHead>
            </div>
            <span />
        </div>
    )
}
