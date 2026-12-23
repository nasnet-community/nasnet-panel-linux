import type React from "react"
import { useTranslation } from "react-i18next"
import { HiOutlineDotsVertical, HiOutlineDuplicate, HiOutlinePencil, HiOutlineTrash } from "react-icons/hi"
import { ArrowDown, ArrowUp, ArrowUpDown, Info } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Switch } from "@/components/ui/switch"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { cn } from "@/lib/utils"
import type { HostWithRelations } from "@/lib/types"

export interface HostRowActions {
    onEdit: (host: HostWithRelations) => void
    onDelete: (host: HostWithRelations) => void
    onDuplicate: (host: HostWithRelations) => void
    onToggle: (host: HostWithRelations) => void
    onTagClick: (tag: string) => void
}

/** An info host only shows a line of text in the subscription; it has no server. */
export function isInfoHost(host: HostWithRelations): boolean {
    return !!host.plan_id && !host.inbound_id
}

function securityLabel(security: string, t: (k: string) => string): { label: string; variant: "default" | "success" | "outline" } {
    switch (security?.toLowerCase()) {
        case "tls": return { label: "TLS", variant: "success" }
        case "reality": return { label: "Reality", variant: "default" }
        case "none": return { label: t("cards.securityNone"), variant: "outline" }
        default: return { label: security || t("hostFields.inherit"), variant: "outline" }
    }
}

/** The hosts of one group as table rows. A row opens the host; the checkbox picks it for bulk edits. */
export type HostSort = { by: string; order: "asc" | "desc" }

/** A header that sorts the list by its column; a second click flips the order. */
function SortHead({ column, sort, onSort, children }: { column: string; sort: HostSort; onSort: (column: string) => void; children: React.ReactNode }) {
    const on = sort.by === column
    const Icon = !on ? ArrowUpDown : sort.order === "asc" ? ArrowUp : ArrowDown
    return (
        <TableHead aria-sort={on ? (sort.order === "asc" ? "ascending" : "descending") : "none"}>
            <button type="button" onClick={() => onSort(column)} className="-ms-1 inline-flex items-center gap-1 rounded px-1 uppercase transition-colors hover:text-foreground">
                {children}
                <Icon className={cn("size-3.5", !on && "opacity-30")} />
            </button>
        </TableHead>
    )
}

export function HostTable({ hosts, selected, onToggleSelect, onSelectAll, actions, sort, onSort }: {
    hosts: HostWithRelations[]
    selected: Set<number>
    onToggleSelect: (id: number) => void
    /** Picks every row of this table, or none when all are picked. */
    onSelectAll: (ids: number[], on: boolean) => void
    actions: HostRowActions
    sort: HostSort
    onSort: (column: string) => void
}) {
    const { t } = useTranslation("nodes")
    const ids = hosts.map((h) => h.id)
    const picked = ids.filter((id) => selected.has(id)).length
    const all = picked === ids.length && ids.length > 0

    return (
        <Table>
            <TableHeader>
                <TableRow>
                    <TableHead className="w-10">
                        <Checkbox
                            checked={all ? true : picked > 0 ? "indeterminate" : false}
                            onCheckedChange={() => onSelectAll(ids, !all)}
                            aria-label={t("hosts.columns.selectAll")}
                        />
                    </TableHead>
                    <SortHead column="remark" sort={sort} onSort={onSort}>{t("hosts.columns.remark")}</SortHead>
                    <SortHead column="security" sort={sort} onSort={onSort}>{t("hosts.columns.protocol")}</SortHead>
                    <SortHead column="address" sort={sort} onSort={onSort}>{t("hosts.columns.address")}</SortHead>
                    <TableHead>{t("hosts.columns.inbound")}</TableHead>
                    <SortHead column="priority" sort={sort} onSort={onSort}>{t("hosts.columns.priority")}</SortHead>
                    <TableHead>{t("hosts.columns.tags")}</TableHead>
                    <TableHead>{t("hosts.columns.enabled")}</TableHead>
                    <TableHead className="w-12"><span className="sr-only">{t("table.actions")}</span></TableHead>
                </TableRow>
            </TableHeader>
            <TableBody>
                {hosts.map((host) => {
                    const info = isInfoHost(host)
                    const security = securityLabel(host.security, t)
                    return (
                        <TableRow
                            key={host.id}
                            data-state={selected.has(host.id) ? "selected" : undefined}
                            className={cn("cursor-pointer", host.is_disabled && "text-muted-foreground")}
                            onClick={(e) => {
                                if ((e.target as HTMLElement).closest("button,[role=checkbox],[role=switch],a")) return
                                if (e.metaKey || e.ctrlKey) onToggleSelect(host.id)
                                else actions.onEdit(host)
                            }}
                        >
                            <TableCell>
                                <Checkbox
                                    checked={selected.has(host.id)}
                                    onCheckedChange={() => onToggleSelect(host.id)}
                                    aria-label={t("hosts.columns.select", { name: host.remark || t("cards.noRemark") })}
                                />
                            </TableCell>
                            <TableCell className="max-w-64">
                                <div className="flex items-center gap-2">
                                    {info && (
                                        <Badge variant="warning" className="h-5 gap-1 px-1.5 text-[11px]">
                                            <Info className="size-3" />
                                            {t("cards.info")}
                                        </Badge>
                                    )}
                                    <span className={cn("truncate font-medium", info && "font-mono text-xs font-normal")}>
                                        {host.remark || t("cards.noRemark")}
                                    </span>
                                </div>
                            </TableCell>
                            <TableCell>
                                {info ? <span className="text-muted-foreground">—</span> : (
                                    <div className="flex items-center gap-1.5">
                                        {host.inbound?.protocol && (
                                            <Badge variant="secondary" className="h-5 px-1.5 font-mono text-[11px]">{host.inbound.protocol.toUpperCase()}</Badge>
                                        )}
                                        <Badge variant={security.variant} className="h-5 px-1.5 text-[11px]">{security.label}</Badge>
                                    </div>
                                )}
                            </TableCell>
                            <TableCell className="font-mono text-xs">
                                {info ? <span className="text-muted-foreground">—</span> : (
                                    <span dir="ltr">{host.address || t("hostFields.inherit")}{host.port != null && `:${host.port}`}</span>
                                )}
                            </TableCell>
                            <TableCell className="text-xs text-muted-foreground">
                                {host.inbound ? (
                                    <span className="whitespace-nowrap">
                                        {host.inbound.node?.name || t("filters.nodeChip", { id: host.inbound.node_id })}
                                        <span className="mx-1 text-muted-foreground/40">·</span>
                                        <span className="font-mono">{host.inbound.tag}</span>
                                    </span>
                                ) : "—"}
                            </TableCell>
                            <TableCell className="font-mono text-xs tabular-nums">{host.priority}</TableCell>
                            <TableCell>
                                <div className="flex flex-wrap gap-1">
                                    {(host.tags || []).map((tag) => (
                                        <button key={tag} type="button" onClick={() => actions.onTagClick(tag)}>
                                            <Badge variant="secondary" className="h-5 cursor-pointer px-1.5 text-[11px] hover:bg-accent">#{tag}</Badge>
                                        </button>
                                    ))}
                                </div>
                            </TableCell>
                            <TableCell>
                                <Switch
                                    checked={!host.is_disabled}
                                    onCheckedChange={() => actions.onToggle(host)}
                                    aria-label={t("hosts.columns.enabled")}
                                />
                            </TableCell>
                            <TableCell className="text-end">
                                <DropdownMenu>
                                    <DropdownMenuTrigger asChild>
                                        <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={t("table.actions")}>
                                            <HiOutlineDotsVertical className="h-4 w-4" />
                                        </Button>
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent align="end">
                                        <DropdownMenuItem onClick={() => actions.onEdit(host)}>
                                            <HiOutlinePencil className="me-2 h-4 w-4" />
                                            {t("hosts.edit")}
                                        </DropdownMenuItem>
                                        <DropdownMenuItem onClick={() => actions.onDuplicate(host)}>
                                            <HiOutlineDuplicate className="me-2 h-4 w-4" />
                                            {t("cards.duplicate")}
                                        </DropdownMenuItem>
                                        <DropdownMenuItem onClick={() => actions.onDelete(host)} className="text-destructive focus:text-destructive">
                                            <HiOutlineTrash className="me-2 h-4 w-4" />
                                            {t("page.delete.confirm")}
                                        </DropdownMenuItem>
                                    </DropdownMenuContent>
                                </DropdownMenu>
                            </TableCell>
                        </TableRow>
                    )
                })}
            </TableBody>
        </Table>
    )
}
