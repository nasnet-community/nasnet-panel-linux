import { useState } from "react"
import { PageHeader } from "@/components/shared/page-header"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { Input } from "@/components/ui/input"
import { FilterChoice, FiltersMenu } from "@/components/shared/filters-menu"
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "@/components/ui/table"
import { formatRelativeTime } from "@/lib/utils"
import { HiOutlineClipboardList } from "react-icons/hi"
import { Search } from "lucide-react"
import { useAuditLogs } from "@/lib/queries"
import { PaginationNav } from "@/components/ui/pagination-nav"
import { EmptyState } from "@/components/ui/empty-state"
import type { AuditListParams, AuditLog } from "@/lib/api/audit"
import { AUDIT_ACTIONS, auditWords } from "@/lib/audit-actions"
import { useTranslation } from "react-i18next"
import { intlLocale } from "@/i18n/format"

const ENTITY_TYPES = [
    { value: "user", label: "audit.entityTypes.user" },
    { value: "plan", label: "audit.entityTypes.plan" },
    { value: "subscription", label: "audit.entityTypes.subscription" },
    { value: "payment", label: "audit.entityTypes.payment" },
    { value: "node", label: "audit.entityTypes.node" },
    { value: "setting", label: "audit.entityTypes.setting" },
]

const PER_PAGE = 20

function TableSkeleton() {
    return (
        <>
            {[1, 2, 3, 4, 5].map((i) => (
                <TableRow key={i}>
                    <TableCell><Skeleton className="h-4 w-24" /></TableCell>
                    <TableCell><Skeleton className="h-4 w-20" /></TableCell>
                    <TableCell><Skeleton className="h-4 w-24" /></TableCell>
                    <TableCell><Skeleton className="h-4 w-28" /></TableCell>
                    <TableCell><Skeleton className="h-4 w-24" /></TableCell>
                    <TableCell><Skeleton className="h-4 w-16" /></TableCell>
                </TableRow>
            ))}
        </>
    )
}

export default function AuditPage() {
    const { t } = useTranslation("logs")
    const entityName = (type: string) => t(`audit.entityValue.${type}`, { defaultValue: type })
    // A wrong password is written down under the same action
    const actionName = ({ action, new_values }: AuditLog) =>
        auditWords(t, action === "auth.admin_login" && new_values?.includes('"invalid_') ? `${action}_failed` : action)
    const actorName = (log: AuditLog) => {
        if (log.source === "scheduler" || (!log.actor_name && !log.actor_id)) return t("audit.panel")
        return log.actor_name || t("audit.userId", { id: log.actor_id })
    }
    const [page, setPage] = useState(1)
    const [entityType, setEntityType] = useState<string>("")
    const [action, setAction] = useState("")

    const params: AuditListParams = {
        offset: (page - 1) * PER_PAGE,
        limit: PER_PAGE,
    }
    if (entityType) params.entity_type = entityType
    // The server only knows an action by its own name
    const typed = action.trim().toLowerCase()
    if (typed) params.action = AUDIT_ACTIONS.find((a) => auditWords(t, a).toLowerCase() === typed) ?? action.trim()

    const { data, isLoading } = useAuditLogs(params)

    const logs = data?.data || []
    const total = data?.meta?.total || 0
    const totalPages = Math.ceil(total / PER_PAGE)
    const hasNextPage = page < totalPages

    const hasFilters = entityType || action

    const clearFilters = () => {
        setEntityType("")
        setPage(1)
    }

    return (
        <div className="space-y-6 animate-in fade-in duration-500">
            {/* Header */}
            <PageHeader
                title={t("audit.title")}
                description={t("audit.description")}
            />

            <Card>
                <CardHeader>
                    <CardTitle>{t("audit.activityHistory")}</CardTitle>
                    <CardDescription>
                        {total > 0 ? t("audit.totalEntries", { count: total }) : t("audit.allRecorded")}
                    </CardDescription>
                </CardHeader>
                <CardContent>
                    {/* Toolbar */}
                    <div className="mb-4 flex flex-wrap items-center gap-2">
                        <div className="relative w-full sm:w-80">
                            <Search className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                            <Input
                                type="text"
                                placeholder={t("audit.filterByAction")}
                                aria-label={t("audit.action")}
                                value={action}
                                onChange={(e) => { setAction(e.target.value); setPage(1) }}
                                className="h-9 ps-9"
                            />
                        </div>
                        <FiltersMenu label={t("audit.filters")} active={entityType ? 1 : 0} clearLabel={t("audit.clearFilters")} onClear={clearFilters}>
                            <FilterChoice
                                label={t("audit.entityType")}
                                value={entityType || "all"}
                                onChange={(v) => { setEntityType(v === "all" ? "" : v); setPage(1) }}
                                options={[
                                    { value: "all", label: t("audit.allEntities") },
                                    ...ENTITY_TYPES.map((et) => ({ value: et.value, label: t(et.label) })),
                                ]}
                            />
                        </FiltersMenu>
                    </div>

                    {/* Desktop Table */}
                    <div className="hidden md:block">
                    <Table>
                        <TableHeader>
                            <TableRow>
                                <TableHead>{t("audit.columns.time")}</TableHead>
                                <TableHead>{t("audit.columns.actor")}</TableHead>
                                <TableHead>{t("audit.columns.action")}</TableHead>
                                <TableHead>{t("audit.columns.entity")}</TableHead>
                                <TableHead>{t("audit.columns.ip")}</TableHead>
                                <TableHead>{t("audit.columns.source")}</TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {isLoading ? (
                                <TableSkeleton />
                            ) : logs.length > 0 ? (
                                logs.map((log) => (
                                    <TableRow key={log.id}>
                                        <TableCell className="text-sm text-muted-foreground whitespace-nowrap" title={new Date(log.created_at).toLocaleString(intlLocale())}>
                                            {formatRelativeTime(log.created_at)}
                                        </TableCell>
                                        <TableCell className="font-medium">
                                            {actorName(log)}
                                        </TableCell>
                                        <TableCell>
                                            <code className="text-xs bg-muted px-1.5 py-0.5 rounded" title={log.action}>
                                                {actionName(log)}
                                            </code>
                                        </TableCell>
                                        <TableCell className="text-sm">
                                            <span className="capitalize">{entityName(log.entity_type)}</span>
                                            {log.entity_id > 0 && (
                                                <span className="text-muted-foreground ms-1">#{log.entity_id}</span>
                                            )}
                                        </TableCell>
                                        <TableCell className="text-sm text-muted-foreground font-mono">
                                            {log.ip_address || "-"}
                                        </TableCell>
                                        <TableCell className="text-sm text-muted-foreground capitalize">
                                            {log.source || "-"}
                                        </TableCell>
                                    </TableRow>
                                ))
                            ) : (
                                <TableRow>
                                    <TableCell colSpan={6}>
                                        <EmptyState
                                            icon={HiOutlineClipboardList}
                                            title={t("audit.empty.title")}
                                            description={hasFilters ? t("audit.empty.filtered") : t("audit.empty.description")}
                                        />
                                    </TableCell>
                                </TableRow>
                            )}
                        </TableBody>
                    </Table>

                    {logs.length > 0 && (
                        <PaginationNav
                            page={page}
                            hasNextPage={hasNextPage}
                            totalPages={totalPages > 0 ? totalPages : undefined}
                            onPageChange={setPage}
                            showingCount={logs.length}
                            className="mt-4"
                        />
                    )}
                    </div>

                    {/* Mobile Card View */}
                    <div className="md:hidden space-y-3">
                        {isLoading ? (
                            <div className="space-y-3">
                                {[1, 2, 3].map((i) => <Skeleton key={i} className="h-28 w-full rounded-xl" />)}
                            </div>
                        ) : logs.length > 0 ? (
                            logs.map((log) => (
                                <div key={log.id} className="space-y-2 rounded-lg border p-4">
                                        <div className="flex items-start justify-between">
                                            <div>
                                                <p className="font-medium text-sm">
                                                    {actorName(log)}
                                                </p>
                                                <p className="text-xs text-muted-foreground" title={new Date(log.created_at).toLocaleString(intlLocale())}>
                                                    {formatRelativeTime(log.created_at)}
                                                </p>
                                            </div>
                                            <code className="text-xs bg-muted px-1.5 py-0.5 rounded" title={log.action}>
                                                {actionName(log)}
                                            </code>
                                        </div>
                                        <div className="grid grid-cols-2 gap-2 text-xs pt-1">
                                            <div>
                                                <span className="text-muted-foreground">{t("audit.mobile.entity")} </span>
                                                <span className="capitalize">{entityName(log.entity_type)}</span>
                                                {log.entity_id > 0 && <span className="text-muted-foreground"> #{log.entity_id}</span>}
                                            </div>
                                            <div>
                                                <span className="text-muted-foreground">{t("audit.mobile.ip")} </span>
                                                <span className="font-mono" dir="ltr">{log.ip_address || "-"}</span>
                                            </div>
                                            <div>
                                                <span className="text-muted-foreground">{t("audit.mobile.source")} </span>
                                                <span className="capitalize">{log.source || "-"}</span>
                                            </div>
                                        </div>
                                </div>
                            ))
                        ) : (
                            <EmptyState
                                icon={HiOutlineClipboardList}
                                title={t("audit.empty.title")}
                                description={hasFilters ? t("audit.empty.filtered") : t("audit.empty.description")}
                            />
                        )}

                        {logs.length > 0 && (
                            <PaginationNav
                                page={page}
                                hasNextPage={hasNextPage}
                                totalPages={totalPages > 0 ? totalPages : undefined}
                                onPageChange={setPage}
                                showingCount={logs.length}
                            />
                        )}
                    </div>
                </CardContent>
            </Card>
        </div>
    )
}
