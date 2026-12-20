import { useTranslation } from "react-i18next"
import i18n from "@/i18n"
import { intlLocale, isFarsi } from "@/i18n/format"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { MoreHorizontal, Pencil, Trash2, Eye, RefreshCw } from "lucide-react"
import type { SNI } from "@/lib/types"
import { useSNIUsage } from "@/lib/queries"
import { cn } from "@/lib/utils"
import { type DataTableColumn } from "@nasnet-community/ui"
import { PagedDataTable } from "@/components/shared/paged-data-table"
import { IssueIcon } from "@/components/certificates/issue-icon"

interface DomainsTableProps {
    domains: SNI[]
    isLoading: boolean
    onViewDetails: (domain: SNI) => void
    onEdit: (domain: SNI) => void
    onDelete: (id: number) => void
    onRenew: (id: number) => void
}

function getMode(sni: SNI): { label: string; variant: "default" | "secondary" | "outline" } {
    if (sni.is_auto_issued) return { label: i18n.t("certificates:domainsTable.modeAcme"), variant: "default" }
    if (sni.use_path_mode) return { label: i18n.t("certificates:domainsTable.modePath"), variant: "outline" }
    return { label: i18n.t("certificates:domainsTable.modeContent"), variant: "secondary" }
}

function getExpiryStatus(expiresAt: string): { label: string; className: string } {
    if (!expiresAt || expiresAt === "0001-01-01T00:00:00Z") {
        return { label: i18n.t("certificates:domainsTable.na"), className: "text-muted-foreground" }
    }
    const now = new Date()
    const expiry = new Date(expiresAt)
    const daysUntil = Math.ceil((expiry.getTime() - now.getTime()) / (1000 * 60 * 60 * 24))

    if (daysUntil < 0) return { label: i18n.t("certificates:domainsTable.expiredAgo", { days: Math.abs(daysUntil) }), className: "text-red-500" }
    if (daysUntil <= 7) return { label: i18n.t("certificates:domainsTable.daysLeft", { days: daysUntil }), className: "text-red-500" }
    if (daysUntil <= 30) return { label: i18n.t("certificates:domainsTable.daysLeft", { days: daysUntil }), className: "text-amber-500" }
    return { label: expiry.toLocaleDateString(isFarsi() ? intlLocale() : undefined), className: "text-muted-foreground" }
}

// UsedByCell fetches how many inbounds reference this domain's cert. One query
// per row — fine for the small domain list, cached for a minute.
function UsedByCell({ sniId }: { sniId: number }) {
    const { t } = useTranslation("certificates")
    const { data: usedBy } = useSNIUsage(sniId)
    if (usedBy === undefined) return <span className="text-xs text-muted-foreground">—</span>
    if (usedBy === 0) return <span className="text-xs text-muted-foreground">—</span>
    return <span className="text-xs">{t("domainsTable.inbounds", { count: usedBy })}</span>
}

function IssueErrorIcon({ domain, error }: { domain: string; error: string }) {
    const { t } = useTranslation("certificates")
    return (
        <IssueIcon label={t("domainsTable.issueFailedFor", { domain })} title={t("domainsTable.issueFailedTitle")}>
            <p dir="ltr" className="break-words font-mono">{error}</p>
        </IssueIcon>
    )
}

// A missing expiry date ("0001-01-01…") sorts last.
function expiryTime(expiresAt: string): number {
    if (!expiresAt || expiresAt === "0001-01-01T00:00:00Z") return Number.MAX_SAFE_INTEGER
    return new Date(expiresAt).getTime()
}

/** The domains list on nasnet-ui's DataTable, sortable by name, domain, mode and expiry. */
export function DomainsTable({ domains, isLoading, onViewDetails, onEdit, onDelete, onRenew }: DomainsTableProps) {
    const { t } = useTranslation("certificates")

    const menu = (sni: SNI) => (
        // The row opens the details; keep menu clicks from doing that too.
        <div className="flex justify-end" onClick={(e) => e.stopPropagation()}>
            <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={t("domainsTable.actionsFor", { name: sni.domain })}>
                        <MoreHorizontal className="h-4 w-4" />
                    </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                    <DropdownMenuItem onClick={() => onViewDetails(sni)}>
                        <Eye className="h-4 w-4 me-2" />
                        {t("domainsTable.viewDetails")}
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => onEdit(sni)}>
                        <Pencil className="h-4 w-4 me-2" />
                        {t("shared.edit")}
                    </DropdownMenuItem>
                    {sni.is_auto_issued && (
                        <DropdownMenuItem onClick={() => onRenew(sni.id)}>
                            <RefreshCw className="h-4 w-4 me-2" />
                            {t("domainsTable.renew")}
                        </DropdownMenuItem>
                    )}
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onClick={() => onDelete(sni.id)} className="text-destructive focus:text-destructive">
                        <Trash2 className="h-4 w-4 me-2" />
                        {t("shared.delete")}
                    </DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>
        </div>
    )

    const columns: DataTableColumn<SNI>[] = [
        {
            key: "name", header: t("domainsTable.colName"), sortValue: (s) => s.name.toLowerCase(),
            // A failed certificate issue gets a red icon; clicking it shows the error.
            cell: (s) => (
                <div className="flex items-center gap-1.5">
                    <span className="font-medium">{s.name}</span>
                    {s.issue_error && <IssueErrorIcon domain={s.domain} error={s.issue_error} />}
                </div>
            ),
        },
        {
            key: "domain", header: t("domainsTable.colDomain"), sortValue: (s) => s.domain.toLowerCase(),
            cell: (s) => <code dir="ltr" className="text-xs bg-muted/50 px-1.5 py-0.5 rounded font-mono">{s.domain}</code>,
        },
        {
            key: "mode", header: t("domainsTable.colMode"), sortValue: (s) => getMode(s).label,
            cell: (s) => {
                const mode = getMode(s)
                return (
                    <>
                        <Badge variant={mode.variant} className="text-xs">{mode.label}</Badge>
                        {s.is_auto_issued && s.auto_renew && <Badge variant="outline" className="text-xs ms-1">{t("domainsTable.autoRenew")}</Badge>}
                    </>
                )
            },
        },
        {
            key: "expiry", header: t("domainsTable.colExpiry"), sortValue: (s) => expiryTime(s.expires_at),
            cell: (s) => {
                const expiry = getExpiryStatus(s.expires_at)
                return <span className={cn("text-xs", expiry.className)}>{expiry.label}</span>
            },
        },
        {
            key: "alpn", header: t("domainsTable.colAlpn"), hideBelow: "lg",
            cell: (s) => <span className="text-xs text-muted-foreground font-mono">{s.alpn || "h2,http/1.1"}</span>,
        },
        { key: "usedBy", header: t("domainsTable.colUsedBy"), hideBelow: "md", cell: (s) => <UsedByCell sniId={s.id} /> },
        { key: "actions", header: <span className="sr-only">{t("domainsTable.colActions")}</span>, width: "60px", align: "end", cell: menu },
    ]

    return (
        <PagedDataTable
            columns={columns}
            rows={domains}
            rowKey={(s) => String(s.id)}
            defaultSort={{ key: "expiry", direction: "asc" }}
            onRowClick={onViewDetails}
            loading={isLoading}
            loadingRows={3}
        />
    )
}
