import type { ReactNode } from "react"
import { useMemo } from "react"
import { useTranslation } from "react-i18next"
import { AnimatePresence, motion, useReducedMotion } from "framer-motion"
import { ChevronDown, Download, Eye, ListFilter, MoreHorizontal, Search, Trash2, XCircle } from "lucide-react"
import { toast } from "@/lib/toast"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { useConfirm } from "@/components/ui/confirm-dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import {
    DropdownMenu as UIDropdownMenu,
    DropdownMenuCheckboxItem as UIDropdownMenuCheckboxItem,
    DropdownMenuContent as UIDropdownMenuContent,
    DropdownMenuItem as UIDropdownMenuItem,
    DropdownMenuSeparator as UIDropdownMenuSeparator,
    DropdownMenuTrigger as UIDropdownMenuTrigger,
    type DataTableColumn,
} from "@nasnet-community/ui"
import { PagedDataTable } from "@/components/shared/paged-data-table"
import { useIsMobile } from "@/hooks/use-is-mobile"
import { useDeleteCert, useRevokeCert } from "@/lib/queries"
import type { CertSummary } from "@/lib/types"
import { cn, formatDate } from "@/lib/utils"
import { useCertificatesStore, type LedgerFilter } from "@/store/certificates-store"
import { certErrorMessage, certTypeLabel, daysLabel, isCurrentCertRefusal, toneBadge, type Tone } from "./cert-helpers"
import { downloadCert } from "./cert-node-row"
import { cardShell, T } from "./cert-ui"

type Status = "valid" | "expiring" | "expired" | "revoked" | "orphan" | "legacy"

const STATUS_TONE: Record<Status, Tone> = {
    valid: "ok",
    expiring: "warn",
    expired: "danger",
    revoked: "muted",
    orphan: "warn",
    legacy: "muted",
}

const FILTERS: LedgerFilter[] = ["valid", "expiring", "revoked", "orphan", "legacy"]

function statusOf(c: CertSummary): Status {
    if (c.is_revoked) return "revoked"
    if (c.days_left < 0) return "expired"
    if (c.orphan) return "orphan"
    if (c.type === "master" || c.type === "public") return "legacy"
    if (c.days_left <= 30) return "expiring"
    return "valid"
}

function matches(c: CertSummary, f: LedgerFilter): boolean {
    if (f === "legacy") return c.type === "master" || c.type === "public"
    return statusOf(c) === f
}

export function CertLedger({ certificates, onView, alerts, actions }: {
    certificates: CertSummary[]
    onView: (c: CertSummary) => void
    /** Shown above the list. */
    alerts?: ReactNode
    /** Buttons at the end of the search row. */
    actions?: ReactNode
}) {
    const { filters, toggleFilter, clearFilters, search, setSearch, selected, toggleSelected, setSelected, clearSelected } = useCertificatesStore()
    const { t } = useTranslation("certificates")
    const reduceMotion = useReducedMotion()
    const confirm = useConfirm()
    const revoke = useRevokeCert()
    const del = useDeleteCert()
    const isMobile = useIsMobile()

    const rows = useMemo(() => {
        const q = search.trim().toLowerCase()
        return certificates.filter(c => (filters.length === 0 || filters.some(f => matches(c, f))) && (!q
            || c.common_name.toLowerCase().includes(q)
            || c.serial.toLowerCase().includes(q)
            || (c.node_name ?? "").toLowerCase().includes(q)))
    }, [certificates, filters, search])
    const selectable = rows.filter(c => c.type !== "ca")
    const picked = selectable.filter(c => selected.has(c.id))

    const single = (c: CertSummary, kind: "revoke" | "delete") => void confirm({
        title: kind === "revoke" ? t("ledger.revokeTitle", { name: c.common_name }) : t("ledger.deleteTitle", { name: c.common_name }),
        description: kind === "revoke"
            ? t("ledger.revokeDescription")
            : t("ledger.deleteDescription"),
        variant: "destructive",
        confirmLabel: kind === "revoke" ? t("shared.revoke") : t("shared.delete"),
        onConfirm: async () => {
            try {
                if (kind === "revoke") await revoke.mutateAsync({ id: c.id })
                else await del.mutateAsync({ id: c.id })
                toast.success(kind === "revoke" ? t("shared.certRevoked") : t("ledger.deleted"))
            } catch (e) {
                toast.error(isCurrentCertRefusal(e) ? t("ledger.currentMsg") : certErrorMessage(e))
                throw e
            }
        },
    })

    const bulk = (kind: "revoke" | "delete") => {
        const targets = kind === "revoke" ? picked.filter(c => !c.is_revoked) : picked
        if (targets.length === 0) return
        void confirm({
            title: kind === "revoke" ? t("ledger.bulkRevokeTitle", { count: targets.length }) : t("ledger.bulkDeleteTitle", { count: targets.length }),
            description: t("ledger.bulkDescription"),
            variant: "destructive",
            confirmLabel: kind === "revoke" ? t("shared.revoke") : t("shared.delete"),
            onConfirm: async () => {
                let done = 0
                let skipped = 0
                const failed: string[] = []
                for (const c of targets) {
                    try {
                        if (kind === "revoke") await revoke.mutateAsync({ id: c.id })
                        else await del.mutateAsync({ id: c.id })
                        done++
                    } catch (e) {
                        if (isCurrentCertRefusal(e)) skipped++
                        else failed.push(`${c.common_name}: ${certErrorMessage(e)}`)
                    }
                }
                clearSelected()
                const parts = [kind === "revoke" ? t("ledger.resultRevoked", { n: done }) : t("ledger.resultDeleted", { n: done })]
                if (skipped) parts.push(t("ledger.skipped", { count: skipped }))
                if (failed.length) toast.warning(t("ledger.resultFailed", { summary: parts.join(t("shared.listSeparator")), list: failed.join("; ") }))
                else toast.success(parts.join(t("shared.listSeparator")))
            },
        })
    }

    const menu = (c: CertSummary) => (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" className="h-11 w-11 sm:h-8 sm:w-8" aria-label={t("ledger.actionsFor", { name: c.common_name })}>
                    <MoreHorizontal className="h-4 w-4" />
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => onView(c)}><Eye className="me-2 h-4 w-4" />{t("ledger.view")}</DropdownMenuItem>
                {(statusOf(c) === "valid" || statusOf(c) === "expiring") && (
                    <DropdownMenuItem onClick={() => void downloadCert(c)}><Download className="me-2 h-4 w-4" />{t("shared.download")}</DropdownMenuItem>
                )}
                {c.type !== "ca" && !c.is_revoked && (
                    <DropdownMenuItem onClick={() => single(c, "revoke")}><XCircle className="me-2 h-4 w-4" />{t("shared.revoke")}</DropdownMenuItem>
                )}
                {c.type !== "ca" && (
                    <DropdownMenuItem className="text-destructive focus:text-destructive" onClick={() => single(c, "delete")}>
                        <Trash2 className="me-2 h-4 w-4" />{t("shared.delete")}
                    </DropdownMenuItem>
                )}
            </DropdownMenuContent>
        </DropdownMenu>
    )

    const statusBadge = (c: CertSummary) => {
        const s = statusOf(c)
        return <Badge variant="outline" className={cn("px-2 py-0 text-[12px]", toneBadge[STATUS_TONE[s]])}>{t(`ledger.status.${s}`)}</Badge>
    }

    // Status sorts by how urgent it is: expired and expiring first, revoked and legacy last.
    const STATUS_RANK: Record<Status, number> = { expired: 0, expiring: 1, orphan: 2, valid: 3, legacy: 4, revoked: 5 }
    const byId = new Map(rows.map(c => [String(c.id), c]))
    const columns: DataTableColumn<CertSummary>[] = [
        { key: "type", header: t("ledger.colType"), sortValue: (c) => certTypeLabel(c.type), cell: (c) => <span className="text-xs text-muted-foreground">{certTypeLabel(c.type)}</span> },
        {
            key: "name", header: t("ledger.colName"), sortValue: (c) => c.common_name.toLowerCase(),
            cell: (c) => (
                <button type="button" className="text-start" onClick={() => onView(c)}>
                    <div className="font-mono text-sm hover:underline">{c.common_name}</div>
                    {c.node_name && <div className={T.meta}>{c.node_name}</div>}
                </button>
            ),
        },
        { key: "status", header: t("ledger.colStatus"), sortValue: (c) => STATUS_RANK[statusOf(c)], cell: (c) => statusBadge(c) },
        {
            key: "expires", header: t("ledger.colExpires"), sortValue: (c) => new Date(c.not_after).getTime(),
            cell: (c) => (
                <div className="text-xs">
                    <div className="tabular-nums">{daysLabel(c.days_left)}</div>
                    <div className={T.meta}>{formatDate(c.not_after)}</div>
                </div>
            ),
        },
        { key: "actions", header: <span className="sr-only">{t("ledger.colActions")}</span>, width: "48px", align: "end", cell: (c) => menu(c) },
    ]

    return (
        <Card className={cn(cardShell, "gap-0 p-0")}>
            <h2 className={cn(T.eyebrow, "flex min-h-12 items-center px-4")}>{t("ledger.title")}</h2>
            {alerts && <div className="px-4 pb-4">{alerts}</div>}
                <div className="flex flex-col gap-3 border-t border-border/60 p-4">
                    <div className="flex flex-wrap items-center gap-2">
                        <div className="relative w-full sm:w-64">
                            <Search className="absolute start-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                            <Input className="h-9 ps-9" placeholder={t("ledger.search")} value={search} onChange={e => setSearch(e.target.value)} />
                        </div>
                        <UIDropdownMenu>
                            <UIDropdownMenuTrigger asChild>
                                <Button variant="outline" size="sm" className="h-9 shrink-0">
                                    <ListFilter className="h-4 w-4" />
                                    {t("ledger.colStatus")}
                                    {filters.length > 0 && <Badge variant="secondary" className="h-5 px-1.5 text-[11px]">{filters.length}</Badge>}
                                    <ChevronDown className="h-3.5 w-3.5 opacity-60" />
                                </Button>
                            </UIDropdownMenuTrigger>
                            <UIDropdownMenuContent align="end" className="w-52">
                                {FILTERS.map(f => (
                                    // Keep the menu open so several statuses can be ticked in a row.
                                    <UIDropdownMenuCheckboxItem key={f} checked={filters.includes(f)} onCheckedChange={() => toggleFilter(f)} onSelect={e => e.preventDefault()}>
                                        {t(`ledger.status.${f}`)}
                                        <span className="ms-auto text-xs tabular-nums text-muted-foreground">{certificates.filter(c => matches(c, f)).length}</span>
                                    </UIDropdownMenuCheckboxItem>
                                ))}
                                {filters.length > 0 && (
                                    <>
                                        <UIDropdownMenuSeparator />
                                        <UIDropdownMenuItem onSelect={clearFilters}>{t("ledger.clearFilters")}</UIDropdownMenuItem>
                                    </>
                                )}
                            </UIDropdownMenuContent>
                        </UIDropdownMenu>
                        {actions && <div className="ms-auto flex flex-wrap items-center gap-2">{actions}</div>}
                    </div>
                    {/* The bar slides open instead of pushing the table down in one jump.
                        The -12px margin cancels the column gap while it's closed. */}
                    <AnimatePresence initial={false}>
                        {picked.length > 0 && (
                            <motion.div
                                key="bulk"
                                initial={{ height: 0, opacity: 0, marginTop: -12 }}
                                animate={{ height: "auto", opacity: 1, marginTop: 0 }}
                                exit={{ height: 0, opacity: 0, marginTop: -12 }}
                                transition={{ duration: reduceMotion ? 0 : 0.18, ease: "easeOut" }}
                                className="overflow-hidden"
                            >
                                <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border/60 bg-muted/30 px-3 py-2 text-sm">
                                    <span className="tabular-nums">{t("ledger.selected", { n: picked.length })}</span>
                                    <Button size="sm" variant="outline" className="h-8" onClick={() => bulk("revoke")}>{t("shared.revoke")}</Button>
                                    <Button size="sm" variant="destructive" className="h-8" onClick={() => bulk("delete")}>{t("shared.delete")}</Button>
                                    <Button size="sm" variant="ghost" className="h-8" onClick={clearSelected}>{t("ledger.clear")}</Button>
                                </div>
                            </motion.div>
                        )}
                    </AnimatePresence>
                    {rows.length === 0 ? (
                        <p className={T.meta}>{t("ledger.noMatch")}</p>
                    ) : isMobile ? (
                        <ul className="flex flex-col divide-y divide-border/60">
                            {rows.map(c => (
                                <li key={c.id} className="flex items-center gap-3 py-2">
                                    {c.type !== "ca"
                                        ? <Checkbox checked={selected.has(c.id)} onCheckedChange={() => toggleSelected(c.id)} aria-label={t("ledger.select", { name: c.common_name })} />
                                        : <span className="w-4" />}
                                    <button type="button" className="min-w-0 flex-1 text-start" onClick={() => onView(c)}>
                                        <div className="truncate font-mono text-sm">{c.common_name}</div>
                                        <div className={cn(T.meta, "flex items-center gap-1.5")}>
                                            <span>{certTypeLabel(c.type)}</span>
                                            {c.node_name && <span>· {c.node_name}</span>}
                                            <span>· {daysLabel(c.days_left)}</span>
                                        </div>
                                    </button>
                                    {statusBadge(c)}
                                    {menu(c)}
                                </li>
                            ))}
                        </ul>
                    ) : (
                        <PagedDataTable
                            columns={columns}
                            rows={rows}
                            rowKey={(c) => String(c.id)}
                            defaultSort={{ key: "expires", direction: "asc" }}
                            selected={new Set(picked.map(c => String(c.id)))}
                            onSelectedChange={(next) => setSelected(selectable.filter(c => next.has(String(c.id))).map(c => c.id))}
                            labels={{ selectAll: t("ledger.selectAll"), selectRow: (key) => t("ledger.select", { name: byId.get(key)?.common_name ?? key }) }}
                            className="rounded-none border-x-0 border-b-0"
                        />
                    )}
                </div>
        </Card>
    )
}
