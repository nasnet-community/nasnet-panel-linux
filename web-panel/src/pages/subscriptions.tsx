import { useEffect, useState, useMemo, useRef } from "react"
import { useTranslation } from "react-i18next"
import { intlLocale } from "@/i18n/format"
import { Link } from "react-router"
import { Badge } from "@/components/ui/badge"
import { Skeleton } from "@/components/ui/skeleton"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { Checkbox } from "@/components/ui/checkbox"
import { FilterPills, type FilterPill } from "@/components/ui/filter-pills"
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "@/components/ui/table"
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog"
import {
    Tooltip,
    TooltipContent,
    TooltipProvider,
    TooltipTrigger,
} from "@/components/ui/tooltip"
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select"
import {
    HiOutlineGlobeAlt,
    HiOutlineRefresh,
    HiOutlineDotsVertical,
    HiOutlineUser,
    HiOutlinePause,
    HiOutlinePlay,
    HiOutlineX,
    HiOutlineSearch,
    HiOutlineClipboardCopy,
    HiOutlineDatabase,
    HiOutlineClock,
    HiOutlineServer,
    HiArrowUp,
    HiArrowDown,
    HiOutlineSortAscending,
    HiOutlineSortDescending,
    HiOutlineAdjustments,
} from "react-icons/hi"
import { HiOutlineLink } from "react-icons/hi2"
import { readSearchInput, isFullUUID } from "@/lib/uuid-search"
import type { Subscription } from "@/lib/types"
import { BANDWIDTH_OPTIONS } from "@/lib/types"
import { cn, formatBytes as formatBytesUtil, formatCompact, getExpiryInfo, copyToClipboard } from "@/lib/utils"
import { PaginationNav } from "@/components/ui/pagination-nav"
import { EmptyState } from "@/components/ui/empty-state"
import { useConfirm } from "@/components/ui/confirm-dialog"
import { SubscriptionStatusBadge } from "@/components/ui/status-badge"
import {
    useSubscriptions,
    usePauseSubscription,
    useResumeSubscription,
    useRevokeSubscription,
    useResetData,
    useDeleteSubscription,
    useBulkSubscriptionAction,
    useBulkSetBandwidthLimit,
    useSubscriptionCounts,
    useOnlineUsersWithIPs,
} from "@/lib/queries"
import { useSubscriptionsStore, type SubscriptionSortField } from "@/store/subscriptions-store"
import { toast } from "@/lib/toast"
import { Plus, Trash2, Pause, Play, X as XIcon, Ban, Wifi, Network } from "lucide-react"
import { motion, AnimatePresence, MotionConfig } from "framer-motion"
import { SubscriptionDetailsSheet } from "@/components/subscription/subscription-details-sheet"
import { SubscriptionFiltersMenu } from "@/components/subscription/subscription-filters-menu"
import { CreateManualSubscriptionDialog } from "@/components/subscription/create-manual-subscription-dialog"
import { DataLimitDialog } from "@/components/subscription/data-limit-dialog"
import { SwipeableSubscriptionRow } from "@/components/subscription/swipeable-subscription-row"
import { BulkManageInboundsDialog } from "@/components/subscription/bulk-manage-inbounds-dialog"
import {
    Sheet,
    SheetContent,
    SheetHeader,
    SheetTitle,
} from "@/components/ui/sheet"
import { getUsageBarColor } from "@/lib/constants/usage-thresholds"

// Data usage progress bar with percentage
// When unlimited, uses relative scaling against maxUsage to visually differentiate usage levels
function DataUsageBar({ used, limit, maxUsage = 0, isTerminated = false }: { used: number; limit: number; maxUsage?: number; isTerminated?: boolean }) {
    const { t } = useTranslation("subscriptions")
    const percentage = limit > 0 ? Math.min((used / limit) * 100, 100) : 0
    const isUnlimited = limit === 0
    const relativePercent = isUnlimited && maxUsage > 0 ? Math.max(2, (used / maxUsage) * 100) : 0

    if (isTerminated) {
        return (
            <div className="space-y-0.5 min-w-[120px] opacity-40">
                <div className="flex justify-between text-xs">
                    <span>{formatBytesUtil(used)}</span>
                    <span className="text-muted-foreground">{t("usage.terminated")}</span>
                </div>
            </div>
        )
    }

    return (
        <div className="space-y-0.5 min-w-[120px]">
            <div className="flex justify-between text-xs">
                <span>{formatBytesUtil(used)}</span>
                <span className="text-muted-foreground">
                    {isUnlimited ? t("usage.unlimited") : formatBytesUtil(limit)}
                </span>
            </div>
            <div className="h-1 bg-muted rounded-full overflow-hidden">
                <div
                    className={cn(
                        "h-full rounded-full transition-all",
                        isUnlimited ? "bg-emerald-500" : getUsageBarColor(percentage)
                    )}
                    style={{ width: isUnlimited ? `${relativePercent}%` : `${percentage}%` }}
                />
            </div>
            {!isUnlimited && percentage > 0 && (
                <p className="text-[11px] text-muted-foreground">{t("usage.percentUsed", { percent: percentage.toLocaleString(intlLocale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 }) })}</p>
            )}
        </div>
    )
}

// Sortable column header (reused pattern from users page)
function SortableHeader({
    children,
    field,
    currentSort,
    currentDir,
    onSort,
}: {
    children: React.ReactNode
    field: SubscriptionSortField
    currentSort: SubscriptionSortField
    currentDir: string
    onSort: (field: SubscriptionSortField) => void
}) {
    const isActive = currentSort === field
    return (
        <button
            onClick={() => onSort(field)}
            className="inline-flex items-center gap-1 hover:text-foreground transition-colors"
        >
            {children}
            {isActive && (
                currentDir === "asc" ?
                    <HiOutlineSortAscending className="w-4 h-4" /> :
                    <HiOutlineSortDescending className="w-4 h-4" />
            )}
        </button>
    )
}

// Table skeleton
function TableSkeleton() {
    return (
        <>
            {[1, 2, 3, 4, 5].map((i) => (
                <TableRow key={i}>
                    <TableCell><Skeleton className="h-4 w-4" /></TableCell>
                    <TableCell><Skeleton className="h-3 w-3 rounded-full" /></TableCell>
                    <TableCell><Skeleton className="h-5 w-9" /></TableCell>
                    <TableCell><Skeleton className="h-4 w-10" /></TableCell>
                    <TableCell><Skeleton className="h-4 w-24" /></TableCell>
                    <TableCell><Skeleton className="h-4 w-20" /></TableCell>
                    <TableCell className="text-center"><Skeleton className="h-4 w-8 mx-auto" /></TableCell>
                    <TableCell><Skeleton className="h-6 w-16 rounded-full" /></TableCell>
                    <TableCell className="text-center"><Skeleton className="h-4 w-6 mx-auto" /></TableCell>
                    <TableCell><Skeleton className="h-6 w-28" /></TableCell>
                    <TableCell><Skeleton className="h-4 w-20" /></TableCell>
                    <TableCell><Skeleton className="h-4 w-20" /></TableCell>
                    <TableCell><Skeleton className="h-8 w-16" /></TableCell>
                </TableRow>
            ))}
        </>
    )
}

export default function SubscriptionsPage() {
    const { t } = useTranslation("subscriptions")
    const confirmDialog = useConfirm()
    const perPage = 20

    // Zustand store for UI state
    const {
        status, page, search, selectedSubscriptions,
        isMultiSelectMode, mobileSearchExpanded,
        sourceFilter, exhaustedFilter,
        sortField, sortDir, toggleSort,
        setStatus, setPage, setSearch, openDetailsSheet, openCreateManualDialog,
        setSourceFilter, setExhaustedFilter,
        clearAdvancedFilters,
        toggleSelectSubscription, selectAll, clearSelection,
        enterMultiSelectMode, exitMultiSelectMode, setMobileSearchExpanded,
        mobileFilterSheetOpen, setMobileFilterSheetOpen,
    } = useSubscriptionsStore()

    // Debounced search
    const [debouncedSearch, setDebouncedSearch] = useState(search)
    useEffect(() => {
        const timer = setTimeout(() => setDebouncedSearch(search), 300)
        return () => clearTimeout(timer)
    }, [search])

    // A pasted subscription link collapses to the key it carries. The field
    // changing under the operator needs a word of explanation, which this flag
    // drives; it clears as soon as they edit what was extracted.
    const [pulledFromLink, setPulledFromLink] = useState(false)
    const handleSearchChange = (raw: string) => {
        const { value, fromLink } = readSearchInput(raw)
        setSearch(value)
        setPulledFromLink(fromLink)
    }
    const clearSearch = () => {
        setSearch("")
        setPulledFromLink(false)
    }

    // Data limit dialog state
    const [dataLimitSub, setDataLimitSub] = useState<Subscription | null>(null)

    // Bulk manage inbounds dialog state
    const [bulkInboundsOpen, setBulkInboundsOpen] = useState(false)

    // Mobile swipe row management — only one row open at a time
    const [openSwipeRowId, setOpenSwipeRowId] = useState<number | null>(null)
    const mobileSearchRef = useRef<HTMLInputElement>(null)

    // Online users with IPs for live status indicator + IP count column
    const { data: onlineUsersWithIPs = {} } = useOnlineUsersWithIPs()
    const onlineEmails = useMemo(() => new Set(Object.keys(onlineUsersWithIPs)), [onlineUsersWithIPs])

    // Compute active advanced filter count
    const activeFilterCount = [sourceFilter, exhaustedFilter].filter(v => v !== "all").length

    // TanStack Query hooks
    const { data: subscriptions = [], isLoading } = useSubscriptions({
        status,
        page,
        perPage,
        search: debouncedSearch,
        source: sourceFilter,
        exhausted: exhaustedFilter,
        sort: sortField,
        order: sortDir,
    })

    // Subscription counts
    const { data: counts } = useSubscriptionCounts()

    // Searching a full UUID is never a browse — the operator wants that one
    // subscription. When it resolves to a single row, open it rather than making
    // them click the only result. Keyed on the query so closing the sheet does
    // not reopen it on the next refetch.
    const autoOpenedFor = useRef<string | null>(null)
    useEffect(() => {
        if (!isFullUUID(debouncedSearch)) {
            autoOpenedFor.current = null
            return
        }
        if (isLoading || subscriptions.length !== 1) return
        if (autoOpenedFor.current === debouncedSearch) return
        autoOpenedFor.current = debouncedSearch
        openDetailsSheet(subscriptions[0])
    }, [debouncedSearch, subscriptions, isLoading, openDetailsSheet])

    // "Adjust your filters" is useless advice for a UUID that simply isn't
    // here — say what the miss actually means instead.
    const emptyStateHint = isFullUUID(debouncedSearch)
        ? t("page.emptyUuid")
        : search || activeFilterCount > 0
            ? t("page.emptyFiltered")
            : undefined

    // Auto-correct page when beyond results (e.g. after filter/delete changes)
    useEffect(() => {
        if (!isLoading && subscriptions.length === 0 && page > 1) {
            setPage(1)
        }
    }, [isLoading, subscriptions.length, page, setPage])

    // Mutation hooks
    const pauseMutation = usePauseSubscription()
    const resumeMutation = useResumeSubscription()
    const revokeMutation = useRevokeSubscription()
    const resetDataMutation = useResetData()
    const deleteMutation = useDeleteSubscription()
    const bulkActionMutation = useBulkSubscriptionAction()
    const bulkBandwidthMutation = useBulkSetBandwidthLimit()

    // Max data usage among unlimited subscriptions (for relative bar scaling)
    const maxUnlimitedUsage = useMemo(() => {
        return subscriptions.reduce((max, s) => {
            const limit = s.custom_data_limit ?? s.data_limit
            if (limit === 0) return Math.max(max, s.data_used)
            return max
        }, 0)
    }, [subscriptions])

    // Selection helpers
    const selectionInfo = useMemo(() => {
        const selectedSubs = subscriptions.filter(s => selectedSubscriptions.has(s.id))
        return {
            canPause: selectedSubs.some(s => s.status === "active"),
            canResume: selectedSubs.some(s => s.status === "paused"),
            canRevoke: selectedSubs.some(s => s.status !== "cancelled"),
            canDelete: selectedSubs.length > 0,
        }
    }, [subscriptions, selectedSubscriptions])

    const allOnPageSelected = subscriptions.length > 0 && subscriptions.every(s => selectedSubscriptions.has(s.id))
    const someOnPageSelected = subscriptions.some(s => selectedSubscriptions.has(s.id))

    const handleSelectAllToggle = () => {
        if (allOnPageSelected) {
            clearSelection()
        } else {
            selectAll(subscriptions.map(s => s.id))
        }
    }

    const handlePauseResume = (sub: Subscription) => {
        if (sub.status === "paused") {
            resumeMutation.mutate(sub.id)
        } else {
            pauseMutation.mutate(sub.id)
        }
    }

    const handleToggle = (sub: Subscription, checked: boolean) => {
        if (checked && sub.status === "paused") {
            resumeMutation.mutate(sub.id)
        } else if (!checked && sub.status === "active") {
            pauseMutation.mutate(sub.id)
        }
    }

    const handleRevoke = async (sub: Subscription) => {
        const confirmed = await confirmDialog({
            title: t("confirm.revoke.title"),
            description: t("confirm.revoke.description"),
            confirmLabel: t("actions.revoke"),
            variant: "destructive",
        })
        if (!confirmed) return
        revokeMutation.mutate(sub.id)
    }

    const handleDelete = async (sub: Subscription) => {
        const confirmed = await confirmDialog({
            title: t("confirm.delete.title"),
            description: t("confirm.delete.description"),
            confirmLabel: t("actions.deletePermanently"),
            variant: "destructive",
        })
        if (!confirmed) return
        deleteMutation.mutate(sub.id)
    }

    const handleResetData = async (sub: Subscription) => {
        const confirmed = await confirmDialog({
            title: t("confirm.resetData.title"),
            description: t("confirm.resetData.description"),
            confirmLabel: t("actions.reset"),
            variant: "destructive",
        })
        if (!confirmed) return
        resetDataMutation.mutate(sub.id)
    }

    const handleCopyLink = async (sub: Subscription) => {
        const link = sub.subscription_url || sub.sub_link
        if (link) {
            if (await copyToClipboard(link)) toast.success(t("toast.linkCopied"))
            else toast.error(t("common:copy.failed"))
        } else {
            toast.error(t("toast.noLink"))
        }
    }

    // Bulk action handlers
    const handleBulkAction = async (action: "pause" | "resume" | "revoke" | "delete") => {
        const ids = Array.from(selectedSubscriptions)
        const confirmed = await confirmDialog({
            title: t(`bulk.${action}.title`),
            description: t(`bulk.${action}.description`, { count: ids.length }),
            confirmLabel: t(`bulk.${action}.label`),
            variant: action === "delete" || action === "revoke" ? "destructive" : "default",
        })
        if (!confirmed) return
        bulkActionMutation.mutate({ action, ids }, {
            onSuccess: () => clearSelection(),
        })
    }

    const handleBulkBandwidth = async (limitMbps: number | null) => {
        const ids = Array.from(selectedSubscriptions)
        const description = limitMbps === null
            ? t("bulk.speed.resetDescription", { count: ids.length })
            : limitMbps === 0
                ? t("bulk.speed.unlimitedDescription", { count: ids.length })
                : t("bulk.speed.setDescription", { count: ids.length, mbps: limitMbps })
        const confirmed = await confirmDialog({
            title: t("bulk.speed.title"),
            description,
            confirmLabel: t("actions.apply"),
            variant: "default",
        })
        if (!confirmed) return
        bulkBandwidthMutation.mutate({ ids, bandwidthLimit: limitMbps }, {
            onSuccess: () => clearSelection(),
        })
    }

    const isAnyMutationPending = pauseMutation.isPending || resumeMutation.isPending || revokeMutation.isPending || resetDataMutation.isPending || deleteMutation.isPending || bulkActionMutation.isPending || bulkBandwidthMutation.isPending

    const canToggle = (sub: Subscription) => sub.status === "active" || sub.status === "paused"

    return (
        <TooltipProvider delayDuration={300}>
        <MotionConfig reducedMotion="user">
            <div className="space-y-4 md:space-y-6 animate-in fade-in duration-500">
                {/* Header (desktop only) — consolidated 2-row layout */}
                <div className="hidden md:flex flex-col gap-3">
                    <h1 className="sr-only">{t("page.title")}</h1>
                    {/* Search, the filters dropdown, and New subscription at the end */}
                    <div className="flex items-center gap-3">
                        <div className="relative flex-1 max-w-md">
                            <HiOutlineSearch className="absolute start-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                            <Input
                                placeholder={t("page.searchPlaceholder")}
                                value={search}
                                onChange={(e) => handleSearchChange(e.target.value)}
                                className="ps-9 h-9 text-sm"
                            />
                            {search && (
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    className="absolute end-1 top-1/2 -translate-y-1/2 h-6 w-6"
                                    onClick={clearSearch}
                                >
                                    <HiOutlineX className="w-3.5 h-3.5" />
                                </Button>
                            )}
                            <AnimatePresence>
                                {pulledFromLink && (
                                    <motion.p
                                        key="link-hint"
                                        initial={{ opacity: 0, y: -3 }}
                                        animate={{ opacity: 1, y: 0 }}
                                        exit={{ opacity: 0, y: -3 }}
                                        transition={{ duration: 0.15 }}
                                        className="absolute z-10 top-full start-0 mt-1.5 flex items-center gap-1.5 text-[12px] text-muted-foreground"
                                    >
                                        <HiOutlineLink className="w-3 h-3 shrink-0" />
                                        {t("page.pulledFromLink")}
                                    </motion.p>
                                )}
                            </AnimatePresence>
                        </div>
                        <SubscriptionFiltersMenu
                            status={status}
                            onStatus={(v) => { setStatus(v); setPage(1) }}
                            source={sourceFilter}
                            onSource={setSourceFilter}
                            usage={exhaustedFilter}
                            onUsage={setExhaustedFilter}
                            counts={counts}
                            onClear={() => { setStatus("all"); clearAdvancedFilters() }}
                        />
                        <div className="flex-1" />
                        <Button variant="success" onClick={() => openCreateManualDialog()} size="sm" className="h-9">
                            <Plus className="w-4 h-4 me-1.5" />
                            {t("page.newSubscription")}
                        </Button>
                    </div>
                </div>

                {/* Subscriptions Table (Desktop) */}
                <div className="hidden md:block">
                        <Table>
                            <TableHeader>
                                <TableRow>
                                    <TableHead className="w-[40px]">
                                        <Checkbox
                                            checked={allOnPageSelected}
                                            ref={(el) => {
                                                if (el) {
                                                    (el as unknown as HTMLInputElement).indeterminate = someOnPageSelected && !allOnPageSelected
                                                }
                                            }}
                                            onCheckedChange={handleSelectAllToggle}
                                            aria-label={t("page.selectAll")}
                                        />
                                    </TableHead>
                                    <TableHead className="w-[32px] px-1">
                                        <Tooltip>
                                            <TooltipTrigger asChild>
                                                <span>
                                                    <SortableHeader field="last_active_at" currentSort={sortField} currentDir={sortDir} onSort={toggleSort}>
                                                        <span className="inline-block w-2.5 h-2.5 rounded-full bg-muted-foreground/40" />
                                                    </SortableHeader>
                                                </span>
                                            </TooltipTrigger>
                                            <TooltipContent>{t("table.onlineStatusSort")}</TooltipContent>
                                        </Tooltip>
                                    </TableHead>
                                    <TableHead className="w-[52px]">{t("table.on")}</TableHead>
                                    <TableHead className="w-[52px]">
                                        <SortableHeader field="id" currentSort={sortField} currentDir={sortDir} onSort={toggleSort}>
                                            {t("table.id")}
                                        </SortableHeader>
                                    </TableHead>
                                    <TableHead>{t("table.user")}</TableHead>
                                    <TableHead>{t("table.label")}</TableHead>
                                    <TableHead className="w-[80px]">{t("table.status")}</TableHead>
                                    <TableHead className="w-[60px] text-center">{t("table.ips")}</TableHead>
                                    <TableHead>
                                        <SortableHeader field="data_used" currentSort={sortField} currentDir={sortDir} onSort={toggleSort}>
                                            {t("table.dataUsage")}
                                        </SortableHeader>
                                    </TableHead>
                                    <TableHead className="text-center">
                                        <SortableHeader field="lifetime_data_used" currentSort={sortField} currentDir={sortDir} onSort={toggleSort}>
                                            {t("table.totalTraffic")}
                                        </SortableHeader>
                                    </TableHead>
                                    <TableHead className="text-center">
                                        <SortableHeader field="end_date" currentSort={sortField} currentDir={sortDir} onSort={toggleSort}>
                                            {t("table.expires")}
                                        </SortableHeader>
                                    </TableHead>
                                    <TableHead className="w-[100px] text-end">{t("table.actions")}</TableHead>
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {isLoading ? (
                                    <TableSkeleton />
                                ) : subscriptions.length > 0 ? (
                                    subscriptions.map((sub) => (
                                        <TableRow
                                            key={sub.id}
                                            className={cn(
                                                "group cursor-pointer hover:bg-muted/50",
                                                selectedSubscriptions.has(sub.id) && "bg-muted/30"
                                            )}
                                            onClick={(e) => {
                                                const target = e.target as HTMLElement
                                                if (target.closest('a') || target.closest('button') || target.closest('[role="menuitem"]') || target.closest('[role="switch"]') || target.closest('[role="checkbox"]')) {
                                                    return
                                                }
                                                openDetailsSheet(sub)
                                            }}
                                        >
                                            {/* Checkbox */}
                                            <TableCell>
                                                <Checkbox
                                                    checked={selectedSubscriptions.has(sub.id)}
                                                    onCheckedChange={() => toggleSelectSubscription(sub.id)}
                                                    aria-label={t("table.selectSubscription", { id: sub.id })}
                                                />
                                            </TableCell>

                                            {/* Online indicator */}
                                            <TableCell className="px-1">
                                                <Tooltip>
                                                    <TooltipTrigger asChild>
                                                        <span
                                                            className={cn(
                                                                "inline-block w-2.5 h-2.5 rounded-full",
                                                                sub.config_email && onlineEmails.has(sub.config_email)
                                                                    ? "bg-emerald-500 animate-pulse"
                                                                    : "bg-muted-foreground/30"
                                                            )}
                                                        />
                                                    </TooltipTrigger>
                                                    <TooltipContent>
                                                        {sub.config_email && onlineEmails.has(sub.config_email) ? t("status.online") : t("status.offline")}
                                                    </TooltipContent>
                                                </Tooltip>
                                            </TableCell>

                                            {/* Toggle switch */}
                                            <TableCell>
                                                <Tooltip>
                                                    <TooltipTrigger asChild>
                                                        <div>
                                                            <Switch
                                                                checked={sub.status === "active"}
                                                                onCheckedChange={(checked) => handleToggle(sub, checked)}
                                                                disabled={!canToggle(sub) || isAnyMutationPending}
                                                                className="data-[state=checked]:bg-emerald-500"
                                                            />
                                                        </div>
                                                    </TooltipTrigger>
                                                    <TooltipContent side="right">
                                                        {canToggle(sub)
                                                            ? sub.status === "active" ? t("table.pauseSubscription") : t("table.resumeSubscription")
                                                            : t("table.cannotToggle", { status: t(`status.${sub.status}`) })
                                                        }
                                                    </TooltipContent>
                                                </Tooltip>
                                            </TableCell>

                                            <TableCell className="font-mono text-muted-foreground">#{sub.id}</TableCell>
                                            <TableCell>
                                                {sub.user_id === null || sub.user_id === 0 ? (
                                                    <Badge variant="outline">{t("filters.manual")}</Badge>
                                                ) : (
                                                    <Link
                                                        to={`/users/${sub.user_id}`}
                                                        className="inline-flex items-center gap-1.5 hover:text-primary hover:underline transition-colors font-medium"
                                                    >
                                                        <HiOutlineUser className="w-3.5 h-3.5 text-muted-foreground" />
                                                        {sub.user?.username || t("table.userFallback", { id: sub.user_id })}
                                                    </Link>
                                                )}
                                            </TableCell>
                                            <TableCell>
                                                <span className="text-sm">{sub.label || "—"}</span>
                                            </TableCell>
                                            <TableCell>
                                                <SubscriptionStatusBadge status={sub.status} />
                                            </TableCell>
                                            <TableCell className="text-center">
                                                {(() => {
                                                    const ips = sub.config_email ? (onlineUsersWithIPs[sub.config_email] || []) : []
                                                    if (ips.length === 0) {
                                                        return <span className="text-muted-foreground/50">&mdash;</span>
                                                    }
                                                    return (
                                                        <Tooltip>
                                                            <TooltipTrigger asChild>
                                                                <span className="inline-flex items-center gap-1 text-sm font-medium cursor-default">
                                                                    <HiOutlineGlobeAlt className="w-3.5 h-3.5 text-muted-foreground" />
                                                                    {ips.length}
                                                                </span>
                                                            </TooltipTrigger>
                                                            <TooltipContent side="bottom" className="max-w-[240px]">
                                                                <div className="space-y-0.5">
                                                                    <p className="text-xs font-medium mb-1">{t("table.connectedIps")}</p>
                                                                    {ips.map((ip) => (
                                                                        <div key={ip} className="text-xs font-mono">{ip}</div>
                                                                    ))}
                                                                </div>
                                                            </TooltipContent>
                                                        </Tooltip>
                                                    )
                                                })()}
                                            </TableCell>
                                            <TableCell>
                                                <DataUsageBar
                                                    used={sub.data_used}
                                                    limit={sub.custom_data_limit ?? sub.data_limit}
                                                    maxUsage={maxUnlimitedUsage}
                                                    isTerminated={sub.status === "cancelled" || sub.status === "expired"}
                                                />
                                            </TableCell>
                                            <TableCell className="text-center">
                                                <Tooltip>
                                                    <TooltipTrigger asChild>
                                                        <span className="text-sm font-mono text-muted-foreground cursor-default">
                                                            {formatCompact((sub.lifetime_data_upload || 0) + (sub.lifetime_data_download || 0))}
                                                        </span>
                                                    </TooltipTrigger>
                                                    <TooltipContent side="bottom">
                                                        <div className="flex flex-col gap-1 text-xs font-mono">
                                                            <span className="inline-flex items-center gap-1">
                                                                <HiArrowUp className="w-3 h-3 text-blue-500" />
                                                                {formatCompact(sub.lifetime_data_upload || 0)}
                                                            </span>
                                                            <span className="inline-flex items-center gap-1">
                                                                <HiArrowDown className="w-3 h-3 text-emerald-500" />
                                                                {formatCompact(sub.lifetime_data_download || 0)}
                                                            </span>
                                                        </div>
                                                    </TooltipContent>
                                                </Tooltip>
                                            </TableCell>
                                            <TableCell className="text-muted-foreground text-sm text-center">
                                                {(() => {
                                                    const expiryDate = sub.is_end_date_custom ? sub.custom_end_date : sub.end_date
                                                    const expiryInfo = getExpiryInfo(expiryDate)
                                                    return (
                                                        <div className="flex justify-center" title={expiryDate ? new Date(expiryDate).toLocaleString(intlLocale()) : t("table.unlimitedDuration")}>
                                                            <Badge variant={expiryInfo.variant}>
                                                                {expiryInfo.text}
                                                            </Badge>
                                                        </div>
                                                    )
                                                })()}
                                            </TableCell>

                                            {/* Action buttons */}
                                            <TableCell>
                                                <div className="flex items-center justify-end gap-1">
                                                    {/* Copy link button */}
                                                    <Tooltip>
                                                        <TooltipTrigger asChild>
                                                            <Button
                                                                variant="ghost"
                                                                size="icon"
                                                                className="h-8 w-8"
                                                                onClick={() => handleCopyLink(sub)}
                                                            >
                                                                <HiOutlineClipboardCopy className="w-4 h-4" />
                                                            </Button>
                                                        </TooltipTrigger>
                                                        <TooltipContent>{t("actions.copySubscriptionLink")}</TooltipContent>
                                                    </Tooltip>

                                                    {/* Data limit button */}
                                                    <Tooltip>
                                                        <TooltipTrigger asChild>
                                                            <Button
                                                                variant="ghost"
                                                                size="icon"
                                                                className="h-8 w-8"
                                                                onClick={() => setDataLimitSub(sub)}
                                                            >
                                                                <HiOutlineDatabase className="w-4 h-4" />
                                                            </Button>
                                                        </TooltipTrigger>
                                                        <TooltipContent>{t("actions.changeDataLimit")}</TooltipContent>
                                                    </Tooltip>

                                                    {/* Three dots menu */}
                                                    <DropdownMenu>
                                                        <DropdownMenuTrigger asChild>
                                                            <Button
                                                                variant="ghost"
                                                                size="icon"
                                                                className="h-8 w-8"
                                                                disabled={isAnyMutationPending}
                                                            >
                                                                <HiOutlineDotsVertical className="w-4 h-4" />
                                                            </Button>
                                                        </DropdownMenuTrigger>
                                                        <DropdownMenuContent align="end" side="left">
                                                            {sub.user_id !== null && sub.user_id !== 0 && (
                                                                <DropdownMenuItem asChild>
                                                                    <Link to={`/users/${sub.user_id}`}>
                                                                        <HiOutlineUser className="w-4 h-4 me-2" />
                                                                        {t("actions.viewUser")}
                                                                    </Link>
                                                                </DropdownMenuItem>
                                                            )}
                                                            <DropdownMenuItem onClick={() => openDetailsSheet(sub)}>
                                                                <HiOutlineGlobeAlt className="w-4 h-4 me-2" />
                                                                {t("actions.manageSubscription")}
                                                            </DropdownMenuItem>
                                                            <DropdownMenuItem onClick={() => handleCopyLink(sub)}>
                                                                <HiOutlineClipboardCopy className="w-4 h-4 me-2" />
                                                                {t("actions.copyLink")}
                                                            </DropdownMenuItem>
                                                            <DropdownMenuItem onClick={() => setDataLimitSub(sub)}>
                                                                <HiOutlineDatabase className="w-4 h-4 me-2" />
                                                                {t("actions.dataLimit")}
                                                            </DropdownMenuItem>
                                                            <DropdownMenuItem onClick={() => handleResetData(sub)}>
                                                                <HiOutlineRefresh className="w-4 h-4 me-2" />
                                                                {t("actions.resetUsage")}
                                                            </DropdownMenuItem>
                                                            <DropdownMenuSeparator />
                                                            {sub.status === "active" && (
                                                                <DropdownMenuItem onClick={() => handlePauseResume(sub)}>
                                                                    <HiOutlinePause className="w-4 h-4 me-2" />
                                                                    {t("actions.pause")}
                                                                </DropdownMenuItem>
                                                            )}
                                                            {sub.status === "paused" && (
                                                                <DropdownMenuItem onClick={() => handlePauseResume(sub)}>
                                                                    <HiOutlinePlay className="w-4 h-4 me-2" />
                                                                    {t("actions.resume")}
                                                                </DropdownMenuItem>
                                                            )}
                                                            <DropdownMenuSeparator />
                                                            <DropdownMenuItem
                                                                onClick={() => handleRevoke(sub)}
                                                                className="text-red-500"
                                                            >
                                                                <HiOutlineX className="w-4 h-4 me-2" />
                                                                {t("actions.revoke")}
                                                            </DropdownMenuItem>
                                                            <DropdownMenuItem
                                                                onClick={() => handleDelete(sub)}
                                                                className="text-red-600"
                                                            >
                                                                <Trash2 className="w-4 h-4 me-2" />
                                                                {t("actions.deletePermanently")}
                                                            </DropdownMenuItem>
                                                        </DropdownMenuContent>
                                                    </DropdownMenu>
                                                </div>
                                            </TableCell>
                                        </TableRow>
                                    ))
                                ) : (
                                    <TableRow>
                                        <TableCell colSpan={13}>
                                            <EmptyState
                                                icon={HiOutlineGlobeAlt}
                                                title={t("page.empty")}
                                                description={emptyStateHint}
                                            />
                                        </TableCell>
                                    </TableRow>
                                )}
                            </TableBody>
                        </Table>
                </div>

                {/* Mobile Compact Header */}
                <div className="md:hidden flex items-center justify-between px-4 py-2.5">
                    <h1 className="sr-only">{t("page.title")}</h1>
                    <span className="text-sm text-muted-foreground">{t("pills.total")} {counts?.all ?? 0}</span>
                    <div className="flex items-center gap-1">
                        <Button
                            variant="ghost"
                            size="icon"
                            className="h-9 w-9"
                            onClick={() => setMobileSearchExpanded(true)}
                        >
                            <HiOutlineSearch className="w-4.5 h-4.5" />
                        </Button>
                        <Button
                            variant="ghost"
                            size="icon"
                            className="h-9 w-9 relative"
                            onClick={() => setMobileFilterSheetOpen(true)}
                        >
                            <HiOutlineAdjustments className="w-4.5 h-4.5" />
                            {(status !== "all" || activeFilterCount > 0) && (
                                <span className="absolute top-1 end-1 w-2 h-2 rounded-full bg-primary" />
                            )}
                        </Button>
                    </div>
                </div>

                {/* Mobile List View */}
                <div className="md:hidden space-y-0 -mt-4 md:mt-0">
                    {/* Mobile select-mode header / search */}
                    {isMultiSelectMode ? (
                        <div className="flex items-center justify-between px-4 py-2 bg-primary/5 border-b">
                            <div className="flex items-center gap-3">
                                <Checkbox
                                    checked={allOnPageSelected}
                                    ref={(el) => {
                                        if (el) {
                                            (el as unknown as HTMLInputElement).indeterminate = someOnPageSelected && !allOnPageSelected
                                        }
                                    }}
                                    onCheckedChange={handleSelectAllToggle}
                                />
                                <span className="text-sm font-medium">
                                    {selectedSubscriptions.size > 0
                                        ? t("page.selected", { count: selectedSubscriptions.size })
                                        : t("page.selectAll")}
                                </span>
                            </div>
                            <Button variant="ghost" size="sm" onClick={exitMultiSelectMode}>
                                <HiOutlineX className="w-4 h-4 me-1" />
                                {t("actions.cancel")}
                            </Button>
                        </div>
                    ) : (
                        <AnimatePresence>
                            {mobileSearchExpanded && (
                                <motion.div
                                    key="search-input"
                                    className="px-4 py-2 border-b"
                                    initial={{ height: 0, opacity: 0 }}
                                    animate={{ height: "auto", opacity: 1 }}
                                    exit={{ height: 0, opacity: 0 }}
                                    transition={{ duration: 0.2 }}
                                >
                                    <div className="flex items-center gap-2">
                                        <div className="relative flex-1">
                                            <HiOutlineSearch className="absolute start-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                                            <Input
                                                ref={mobileSearchRef}
                                                placeholder={t("page.mobileSearchPlaceholder")}
                                                value={search}
                                                onChange={(e) => handleSearchChange(e.target.value)}
                                                className="ps-9 h-9"
                                                autoFocus
                                            />
                                        </div>
                                        <Button
                                            variant="ghost"
                                            size="icon"
                                            className="h-9 w-9 shrink-0"
                                            onClick={() => {
                                                clearSearch()
                                                setMobileSearchExpanded(false)
                                            }}
                                            aria-label={t("page.closeSearch")}
                                        >
                                            <HiOutlineX className="w-4 h-4" />
                                        </Button>
                                    </div>
                                    {pulledFromLink && (
                                        <p className="mt-1.5 flex items-center gap-1.5 text-[12px] text-muted-foreground">
                                            <HiOutlineLink className="w-3 h-3 shrink-0" />
                                            {t("page.pulledFromLink")}
                                        </p>
                                    )}
                                </motion.div>
                            )}
                        </AnimatePresence>
                    )}

                    {/* Subscription rows */}
                    {isLoading ? (
                        <div className="divide-y">
                            {[1, 2, 3, 4, 5, 6].map(i => (
                                <div key={i} className="px-4 py-3 space-y-2">
                                    <div className="flex items-center gap-3">
                                        <Skeleton className="h-5 w-10 rounded-full" />
                                        <Skeleton className="h-4 w-32" />
                                        <Skeleton className="h-5 w-14 rounded-full ms-auto" />
                                    </div>
                                    <div className="flex items-center gap-2 ms-[52px]">
                                        <Skeleton className="h-1.5 flex-1 rounded-full" />
                                        <Skeleton className="h-3 w-16" />
                                    </div>
                                </div>
                            ))}
                        </div>
                    ) : subscriptions.length > 0 ? (
                        <div className="divide-y">
                            {subscriptions.map((sub) => (
                                <SwipeableSubscriptionRow
                                    key={sub.id}
                                    subscription={sub}
                                    maxUsage={maxUnlimitedUsage}
                                    connectedIPs={sub.config_email ? (onlineUsersWithIPs[sub.config_email] || []) : []}
                                    isSelected={selectedSubscriptions.has(sub.id)}
                                    isMultiSelectMode={isMultiSelectMode}
                                    isAnyMutationPending={isAnyMutationPending}
                                    shouldClose={openSwipeRowId !== null && openSwipeRowId !== sub.id}
                                    onOpen={(id) => setOpenSwipeRowId(id)}
                                    onTap={openDetailsSheet}
                                    onToggle={handleToggle}
                                    onToggleSelect={toggleSelectSubscription}
                                    onLongPress={(id) => {
                                        enterMultiSelectMode()
                                        toggleSelectSubscription(id)
                                    }}
                                    onCopyLink={handleCopyLink}
                                    onPauseResume={handlePauseResume}
                                    onDelete={handleDelete}
                                />
                            ))}
                        </div>
                    ) : (
                        <EmptyState
                            icon={HiOutlineGlobeAlt}
                            title={t("page.empty")}
                            description={emptyStateHint}
                        />
                    )}
                </div>

                {/* Unified Pagination */}
                {subscriptions.length > 0 && (
                    <PaginationNav
                        page={page}
                        hasNextPage={subscriptions.length >= perPage}
                        onPageChange={setPage}
                        showingCount={subscriptions.length}
                    />
                )}

                {/* Floating Selection Action Bar */}
                {selectedSubscriptions.size > 0 && (
                    <div className="fixed bottom-[100px] md:bottom-6 left-1/2 -translate-x-1/2 z-50 animate-in slide-in-from-bottom-4 fade-in duration-300">
                        {/* Desktop variant */}
                        <div className="hidden md:flex items-center gap-2 bg-background/95 backdrop-blur-sm border rounded-xl shadow-2xl px-4 py-3">
                            <Badge variant="secondary" className="font-mono text-sm px-3">
                                {t("page.selected", { count: selectedSubscriptions.size })}
                            </Badge>
                            <div className="h-6 w-px bg-border" />
                            <Button
                                variant="outline"
                                size="sm"
                                onClick={() => handleBulkAction("pause")}
                                disabled={!selectionInfo.canPause || bulkActionMutation.isPending}
                            >
                                <Pause className="w-3.5 h-3.5 me-1.5" />
                                {t("actions.pause")}
                            </Button>
                            <Button
                                variant="outline"
                                size="sm"
                                onClick={() => handleBulkAction("resume")}
                                disabled={!selectionInfo.canResume || bulkActionMutation.isPending}
                            >
                                <Play className="w-3.5 h-3.5 me-1.5" />
                                {t("actions.resume")}
                            </Button>
                            <Button
                                variant="outline"
                                size="sm"
                                className="text-amber-600 hover:text-amber-700 border-amber-500/30 hover:border-amber-500/50"
                                onClick={() => handleBulkAction("revoke")}
                                disabled={!selectionInfo.canRevoke || bulkActionMutation.isPending}
                            >
                                <Ban className="w-3.5 h-3.5 me-1.5" />
                                {t("actions.revoke")}
                            </Button>
                            <Button
                                variant="outline"
                                size="sm"
                                className="text-red-600 hover:text-red-700 border-red-500/30 hover:border-red-500/50"
                                onClick={() => handleBulkAction("delete")}
                                disabled={!selectionInfo.canDelete || bulkActionMutation.isPending}
                            >
                                <Trash2 className="w-3.5 h-3.5 me-1.5" />
                                {t("actions.delete")}
                            </Button>
                            <div className="h-6 w-px bg-border" />
                            {/*  Speed limit feature - disabled
                            <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        disabled={bulkBandwidthMutation.isPending}
                                    >
                                        <Wifi className="w-3.5 h-3.5 me-1.5" />
                                        Speed
                                    </Button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="center" side="top" className="min-w-[140px]">
                                    {BANDWIDTH_OPTIONS.map((opt) => (
                                        <DropdownMenuItem
                                            key={opt.value}
                                            onClick={() => handleBulkBandwidth(opt.value === 0 ? 0 : opt.value)}
                                        >
                                            {opt.label}
                                        </DropdownMenuItem>
                                    ))}
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem
                                        onClick={() => handleBulkBandwidth(null)}
                                        className="text-muted-foreground"
                                    >
                                        Reset to default
                                    </DropdownMenuItem>
                                </DropdownMenuContent>
                            </DropdownMenu>
                            */}
                            <Button
                                variant="outline"
                                size="sm"
                                onClick={() => setBulkInboundsOpen(true)}
                                disabled={bulkActionMutation.isPending}
                            >
                                <Network className="w-3.5 h-3.5 me-1.5" />
                                {t("bulk.inbounds")}
                            </Button>
                            <div className="h-6 w-px bg-border" />
                            <Button
                                variant="ghost"
                                size="sm"
                                onClick={clearSelection}
                            >
                                <XIcon className="w-3.5 h-3.5 me-1.5" />
                                {t("actions.clear")}
                            </Button>
                        </div>

                        {/* Mobile variant — icon-only compact buttons */}
                        <div className="flex md:hidden items-center gap-1.5 bg-background/95 backdrop-blur-sm border rounded-xl shadow-2xl px-3 py-2.5">
                            <Badge variant="secondary" className="font-mono text-xs px-2">
                                {selectedSubscriptions.size}
                            </Badge>
                            <div className="h-5 w-px bg-border" />
                            <Button
                                variant="outline"
                                size="icon"
                                className="h-8 w-8"
                                onClick={() => handleBulkAction("pause")}
                                disabled={!selectionInfo.canPause || bulkActionMutation.isPending}
                            >
                                <Pause className="w-3.5 h-3.5" />
                            </Button>
                            <Button
                                variant="outline"
                                size="icon"
                                className="h-8 w-8"
                                onClick={() => handleBulkAction("resume")}
                                disabled={!selectionInfo.canResume || bulkActionMutation.isPending}
                            >
                                <Play className="w-3.5 h-3.5" />
                            </Button>
                            <Button
                                variant="outline"
                                size="icon"
                                className="h-8 w-8 text-amber-600 border-amber-500/30"
                                onClick={() => handleBulkAction("revoke")}
                                disabled={!selectionInfo.canRevoke || bulkActionMutation.isPending}
                            >
                                <Ban className="w-3.5 h-3.5" />
                            </Button>
                            <Button
                                variant="outline"
                                size="icon"
                                className="h-8 w-8 text-red-600 border-red-500/30"
                                onClick={() => handleBulkAction("delete")}
                                disabled={!selectionInfo.canDelete || bulkActionMutation.isPending}
                            >
                                <Trash2 className="w-3.5 h-3.5" />
                            </Button>
                            <div className="h-5 w-px bg-border" />
                            {/*  Speed limit feature (bulk edit) - disabled
                            <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                    <Button
                                        variant="outline"
                                        size="icon"
                                        className="h-8 w-8"
                                        disabled={bulkBandwidthMutation.isPending}
                                    >
                                        <Wifi className="w-3.5 h-3.5" />
                                    </Button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="center" side="top" className="min-w-[140px]">
                                    {BANDWIDTH_OPTIONS.map((opt) => (
                                        <DropdownMenuItem
                                            key={opt.value}
                                            onClick={() => handleBulkBandwidth(opt.value === 0 ? 0 : opt.value)}
                                        >
                                            {opt.label}
                                        </DropdownMenuItem>
                                    ))}
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem
                                        onClick={() => handleBulkBandwidth(null)}
                                        className="text-muted-foreground"
                                    >
                                        Reset to default
                                    </DropdownMenuItem>
                                </DropdownMenuContent>
                            </DropdownMenu>
                            */}
                            <Button
                                variant="outline"
                                size="icon"
                                className="h-8 w-8"
                                onClick={() => setBulkInboundsOpen(true)}
                                disabled={bulkActionMutation.isPending}
                            >
                                <Network className="w-3.5 h-3.5" />
                            </Button>
                            <div className="h-5 w-px bg-border" />
                            <Button
                                variant="ghost"
                                size="icon"
                                className="h-8 w-8"
                                onClick={clearSelection}
                            >
                                <XIcon className="w-3.5 h-3.5" />
                            </Button>
                        </div>
                    </div>
                )}

                {/* Mobile FAB — New Subscription */}
                <AnimatePresence>
                    {selectedSubscriptions.size === 0 && (
                        <motion.button
                            className="fixed bottom-[100px] end-6 z-40 md:hidden w-14 h-14 rounded-full bg-primary text-primary-foreground shadow-lg flex items-center justify-center active:scale-95"
                            onClick={() => openCreateManualDialog()}
                            initial={{ scale: 0, opacity: 0 }}
                            animate={{ scale: 1, opacity: 1 }}
                            exit={{ scale: 0, opacity: 0 }}
                            transition={{ type: "spring", stiffness: 300, damping: 25 }}
                        >
                            <Plus className="w-6 h-6" />
                        </motion.button>
                    )}
                </AnimatePresence>

                <SubscriptionDetailsSheet />
                <CreateManualSubscriptionDialog />

                {/* Data Limit Dialog */}
                <DataLimitDialog
                    open={dataLimitSub !== null}
                    onOpenChange={(open) => { if (!open) setDataLimitSub(null) }}
                    subscription={dataLimitSub}
                />

                {/* Bulk Manage Inbounds Dialog */}
                <BulkManageInboundsDialog
                    open={bulkInboundsOpen}
                    onOpenChange={setBulkInboundsOpen}
                    selectedSubscriptionIds={Array.from(selectedSubscriptions)}
                    onSuccess={clearSelection}
                />


                {/* Mobile Filter Sheet */}
                <Sheet open={mobileFilterSheetOpen} onOpenChange={setMobileFilterSheetOpen}>
                    <SheetContent side="bottom" className="md:hidden rounded-t-2xl max-h-[85vh] overflow-y-auto">
                        <SheetHeader>
                            <SheetTitle>{t("filters.title")}</SheetTitle>
                        </SheetHeader>
                        <div className="space-y-4 py-4">
                            <div>
                                <label className="text-xs font-medium text-muted-foreground mb-2 block">{t("table.status")}</label>
                                <FilterPills
                                    pills={[
                                        { label: t("pills.total"), value: counts?.all ?? 0, filter: "all" as const, activeColor: "bg-primary/10 text-primary border-primary/30" },
                                        { label: t("pills.active"), value: counts?.active ?? 0, filter: "active" as const, activeColor: "bg-emerald-500/10 text-emerald-500 border-emerald-500/30" },
                                        { label: t("pills.paused"), value: counts?.paused ?? 0, filter: "paused" as const, activeColor: "bg-amber-500/10 text-amber-500 border-amber-500/30" },
                                        { label: t("pills.expired"), value: counts?.expired ?? 0, filter: "expired" as const, activeColor: "bg-red-500/10 text-red-500 border-red-500/30" },
                                        { label: t("pills.cancelled"), value: counts?.cancelled ?? 0, filter: "cancelled" as const, activeColor: "bg-muted-foreground/10 text-muted-foreground border-muted-foreground/30" },
                                    ]}
                                    activeFilter={status}
                                    defaultFilter="all"
                                    onFilterChange={(v) => { setStatus(v); setPage(1) }}
                                />
                            </div>
                            <div className="space-y-2">
                                <label className="text-xs font-medium text-muted-foreground block">{t("filters.advanced")}</label>
                                <Select value={sourceFilter} onValueChange={setSourceFilter}>
                                    <SelectTrigger className="w-full">
                                        <SelectValue placeholder={t("filters.source")} />
                                    </SelectTrigger>
                                    <SelectContent>
                                        <SelectItem value="all">{t("filters.allSources")}</SelectItem>
                                        <SelectItem value="manual">{t("filters.manual")}</SelectItem>
                                    </SelectContent>
                                </Select>
                                <Select value={exhaustedFilter} onValueChange={setExhaustedFilter}>
                                    <SelectTrigger className="w-full">
                                        <SelectValue placeholder={t("filters.usage")} />
                                    </SelectTrigger>
                                    <SelectContent>
                                        <SelectItem value="all">{t("filters.allUsage")}</SelectItem>
                                        <SelectItem value="false">{t("filters.available")}</SelectItem>
                                        <SelectItem value="true">{t("filters.exhausted")}</SelectItem>
                                    </SelectContent>
                                </Select>
                                {activeFilterCount > 0 && (
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        onClick={clearAdvancedFilters}
                                        className="text-muted-foreground hover:text-foreground w-full"
                                    >
                                        <HiOutlineX className="h-4 w-4 me-1" />
                                        {t("filters.clear")}
                                    </Button>
                                )}
                            </div>
                        </div>
                    </SheetContent>
                </Sheet>
            </div>
        </MotionConfig>
        </TooltipProvider>
    )
}
