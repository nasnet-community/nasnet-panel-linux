import { useState, useMemo } from "react"
import { useTranslation } from "react-i18next"
import { RefreshCw, Search, Globe } from "lucide-react"
import { toast } from "@/lib/toast"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useSNIs, useDeleteSNI, useRenewSNICert, useSNIUsage, useRefreshDomainExpiry } from "@/lib/queries"
import { cn } from "@/lib/utils"
import { EmptyState } from "@/components/ui/empty-state"
import { QueryError } from "@/components/ui/query-error"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { AddDomainDialog } from "@/components/domains/add-domain-dialog"
import { DomainsTable } from "@/components/domains/domains-table"
import { DomainDetailsDialog } from "@/components/domains/domain-details-dialog"
import { EditDomainDialog } from "@/components/domains/edit-domain-dialog"
import type { DomainCertRow, SNI } from "@/lib/types"
import { certErrorMessage } from "./cert-helpers"
import { CertCard } from "./cert-ui"
/**
 * Domains on the Certificates page: everything the old Domains page did, in one
 * card. Add, search, view, edit, renew and delete domains, and recheck the expiry
 * of certificates read from files.
 */
export function CertDomainsSection({ overviewDomains }: { overviewDomains: DomainCertRow[] }) {
    const { t } = useTranslation("certificates")
    const { data, isLoading, isError, isFetching, refetch } = useSNIs()
    const domains = data ?? []

    const [searchQuery, setSearchQuery] = useState("")
    const [deleteId, setDeleteId] = useState<number | null>(null)
    const [renewId, setRenewId] = useState<number | null>(null)
    const [detailsDomain, setDetailsDomain] = useState<SNI | null>(null)
    const [editDomain, setEditDomain] = useState<SNI | null>(null)

    const deleteMutation = useDeleteSNI()
    const renewMutation = useRenewSNICert()
    const { data: deleteUsage } = useSNIUsage(deleteId ?? 0, deleteId !== null)
    const deleteBlocked = (deleteUsage ?? 0) > 0

    const recheck = useRefreshDomainExpiry()
    const hasFiles = overviewDomains.some(d => d.source === "file")

    const filteredDomains = useMemo(() => {
        if (!searchQuery) return domains
        const q = searchQuery.toLowerCase()
        return domains.filter(d =>
            d.name.toLowerCase().includes(q) ||
            d.domain.toLowerCase().includes(q)
        )
    }, [domains, searchQuery])

    const handleDelete = () => {
        if (deleteId) {
            deleteMutation.mutate(deleteId, { onSuccess: () => setDeleteId(null) })
        }
    }

    const handleRenew = () => {
        if (renewId) {
            renewMutation.mutate(renewId, { onSuccess: () => setRenewId(null) })
        }
    }

    return (
        <CertCard
            title={t("domainsCard.title")}
            aside={
                <div className="flex flex-wrap items-center gap-2">
                    {hasFiles && (
                        <Button variant="outline" size="sm" disabled={recheck.isPending}
                            onClick={() => recheck.mutate(undefined, { onError: (e) => toast.error(certErrorMessage(e)) })}>
                            <RefreshCw className={cn("me-1.5 h-3.5 w-3.5", recheck.isPending && "animate-spin")} />{t("domainsCard.recheck")}
                        </Button>
                    )}
                    <AddDomainDialog />
                </div>
            }
        >
            {isError && (
                <QueryError
                    title={data ? t("domainsPage.refreshError") : t("domainsPage.loadError")}
                    description={data
                        ? t("domainsPage.refreshErrorDescription")
                        : t("domainsPage.loadErrorDescription")}
                    onRetry={() => void refetch()}
                    isRetrying={isFetching}
                />
            )}

            {/* Search */}
            <div className="flex items-center gap-2">
                <div className="relative max-w-md flex-1">
                    <Search className="absolute start-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                    <Input
                        placeholder={t("domainsPage.search")}
                        className="ps-9 h-9"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                    />
                </div>
            </div>

            {/* Content */}
            {isError && !data ? null : filteredDomains.length === 0 && !isLoading ? (
                <EmptyState
                    icon={Globe}
                    title={t("domainsPage.empty")}
                    description={searchQuery ? t("domainsPage.emptySearch") : t("domainsPage.emptyAdd")}
                />
            ) : (
                <DomainsTable
                    domains={filteredDomains}
                    isLoading={isLoading}
                    onViewDetails={setDetailsDomain}
                    onEdit={setEditDomain}
                    onDelete={setDeleteId}
                    onRenew={setRenewId}
                />
            )}

            {/* Delete Confirmation Dialog */}
            <Dialog open={!!deleteId} onOpenChange={(open) => !open && setDeleteId(null)}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>{t("domainsPage.deleteTitle")}</DialogTitle>
                        <DialogDescription>
                            {deleteBlocked
                                ? t("domainsPage.deleteBlocked", { count: deleteUsage ?? 0 })
                                : t("domainsPage.deleteConfirm")}
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter>
                        <Button variant="outline" onClick={() => setDeleteId(null)}>{t("shared.cancel")}</Button>
                        <Button
                            variant="destructive"
                            onClick={handleDelete}
                            disabled={deleteMutation.isPending || deleteBlocked}
                        >
                            {deleteMutation.isPending && <RefreshCw className="me-2 h-4 w-4 animate-spin" />}
                            {t("domainsPage.deleteDomain")}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* Renew Confirmation Dialog */}
            <Dialog open={!!renewId} onOpenChange={(open) => !open && setRenewId(null)}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>{t("domainsPage.renewTitle")}</DialogTitle>
                        <DialogDescription>
                            {t("domainsPage.renewDescription")}
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter>
                        <Button variant="outline" onClick={() => setRenewId(null)}>{t("shared.cancel")}</Button>
                        <Button
                            onClick={handleRenew}
                            disabled={renewMutation.isPending}
                        >
                            {renewMutation.isPending && <RefreshCw className="me-2 h-4 w-4 animate-spin" />}
                            {t("domainsPage.renewCertificate")}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* Details Dialog */}
            <DomainDetailsDialog
                domain={detailsDomain}
                open={!!detailsDomain}
                onOpenChange={(open) => !open && setDetailsDomain(null)}
            />

            {/* Edit Dialog */}
            <EditDomainDialog
                domain={editDomain}
                open={!!editDomain}
                onOpenChange={(open) => !open && setEditDomain(null)}
            />
        </CertCard>
    )
}
