import { useState, useMemo, useCallback } from "react"
import {
    useTable,
    tableFeatures,
    columnFilteringFeature,
    columnVisibilityFeature,
    columnSizingFeature,
    globalFilteringFeature,
    rowSortingFeature,
    rowPaginationFeature,
    createSortedRowModel,
    createFilteredRowModel,
    createPaginatedRowModel,
    filterFns,
    sortFns,
    createColumnHelper,
    flexRender,
    type SortingState,
    type ColumnFiltersState,
} from "@tanstack/react-table"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { FilterChoice, FilterGroup, FilterMultiChoice, FiltersMenu } from "@/components/shared/filters-menu"
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "@/components/ui/table"
import {
    HiOutlineExclamationCircle,
    HiOutlineChevronLeft,
    HiOutlineChevronRight,
} from "react-icons/hi"
import { Search, Copy, Download, Columns3, ArrowUpDown, ArrowUp, ArrowDown } from "lucide-react"
import { useAggregatedAccessLogs, useNodes } from "@/lib/queries"
import { PageHeader } from "@/components/shared/page-header"
import { cn, copyToClipboard } from "@/lib/utils"
import { toast } from "@/lib/toast"
import { formatDistanceToNowStrict } from "date-fns"
import { SubscriptionAutocomplete } from "@/components/ui/subscription-autocomplete"
import type { AggregatedAccessLogEntry, Node } from "@/lib/types"
import { csvCell } from "@/lib/csv"
import { useTranslation } from "react-i18next"
import { dateLocale, intlLocale } from "@/i18n/format"

// --- Column Helper ---
const features = tableFeatures({
    columnFilteringFeature,
    columnVisibilityFeature,
    columnSizingFeature,
    globalFilteringFeature,
    rowSortingFeature,
    rowPaginationFeature,
    filteredRowModel: createFilteredRowModel(),
    sortedRowModel: createSortedRowModel(),
    paginatedRowModel: createPaginatedRowModel(),
    filterFns,
    sortFns,
})
const columnHelper = createColumnHelper<typeof features, AggregatedAccessLogEntry>()

function RelativeTime({ ts }: { ts: number }) {
    const d = new Date(ts * 1000)
    const abs = d.toLocaleString(intlLocale(), {
        month: "short", day: "numeric",
        hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
    })
    let relative: string
    try {
        relative = formatDistanceToNowStrict(d, { addSuffix: true, locale: dateLocale() })
    } catch {
        relative = abs
    }
    return <span title={abs} className="cursor-default">{relative}</span>
}

const FLAG_FALLBACK: Record<string, string> = {}
function countryFlag(code: string) {
    if (!code) return ""
    const upper = code.toUpperCase()
    if (FLAG_FALLBACK[upper]) return FLAG_FALLBACK[upper]
    return String.fromCodePoint(...[...upper].map(c => 0x1F1E6 + c.charCodeAt(0) - 65))
}

// The newest entries across the picked nodes, read again every 10 seconds.
const LIMIT = 500
const REFRESH_MS = 10_000

// --- Page ---
export default function AccessLogsPage() {
    const { t } = useTranslation("logs")
    // --- State ---
    const [selectedNodeIds, setSelectedNodeIds] = useState<number[]>([])
    const [emailFilter, setEmailFilter] = useState("")
    const [debouncedEmail, setDebouncedEmail] = useState("")
    const [sorting, setSorting] = useState<SortingState>([{ id: "timestamp", desc: true }])
    const [columnFilters, setColumnFilters] = useState<ColumnFiltersState>([])
    const [columnVisibility, setColumnVisibility] = useState<Record<string, boolean>>({
        source_ip: false,
        inbound_tag: false,
        outbound_tag: false,
    })
    const [globalFilter, setGlobalFilter] = useState("")

    // Debounce email
    const emailTimeout = useMemo(() => {
        let t: ReturnType<typeof setTimeout>
        return (v: string) => {
            clearTimeout(t)
            t = setTimeout(() => setDebouncedEmail(v), 400)
        }
    }, [])
    const handleEmailChange = useCallback((v: string) => {
        setEmailFilter(v)
        emailTimeout(v)
    }, [emailTimeout])

    // --- Data ---
    const { data: nodes = [] } = useNodes()
    const accessLogNodes = useMemo(() => nodes.filter((n: Node) => n.enable_access_log), [nodes])

    const { data: entries = [], isLoading, isFetching } = useAggregatedAccessLogs({
        nodeIds: selectedNodeIds,
        email: debouncedEmail || undefined,
        limit: LIMIT,
        refreshInterval: REFRESH_MS,
    })

    // --- Summary stats ---
    const stats = useMemo(() => {
        const accepted = entries.filter(e => e.status === "accepted").length
        const rejected = entries.length - accepted
        const uniqueEmails = new Set(entries.map(e => e.email)).size
        const uniqueDomains = new Set(entries.map(e => e.domain)).size
        return { total: entries.length, accepted, rejected, uniqueEmails, uniqueDomains }
    }, [entries])

    // Unique emails from loaded entries for autocomplete
    const localEmails = useMemo(() => [...new Set(entries.map(e => e.email).filter(Boolean))], [entries])

    // --- Columns ---
    const columns = useMemo(() => columnHelper.columns([
        columnHelper.accessor("timestamp", {
            header: ({ column }) => (
                <SortButton column={column}>{t("accessLogs.columns.time")}</SortButton>
            ),
            cell: info => (
                <span className="font-mono text-xs text-muted-foreground whitespace-nowrap">
                    <RelativeTime ts={info.getValue()} />
                </span>
            ),
            size: 110,
        }),
        columnHelper.accessor("node_name", {
            id: "node",
            header: ({ column }) => (
                <SortButton column={column}>{t("accessLogs.columns.node")}</SortButton>
            ),
            cell: info => {
                const row = info.row.original
                return (
                    <span className="whitespace-nowrap text-sm" title={row.node_name}>
                        {countryFlag(row.node_country)}{" "}
                        <span className="text-muted-foreground">{row.node_name}</span>
                    </span>
                )
            },
            size: 120,
        }),
        columnHelper.accessor("status", {
            header: ({ column }) => (
                <SortButton column={column}>{t("accessLogs.columns.status")}</SortButton>
            ),
            cell: info => (
                <Badge variant={info.getValue() === "accepted" ? "success" : "danger"} className="text-[12px] font-medium">
                    {info.getValue() === "accepted" ? t("accessLogs.statusShort.accepted") : t("accessLogs.statusShort.rejected")}
                </Badge>
            ),
            filterFn: "equals",
            size: 80,
        }),
        columnHelper.accessor("network", {
            header: () => t("accessLogs.columns.net"),
            cell: info => (
                <span className="text-xs text-muted-foreground uppercase">{info.getValue()}</span>
            ),
            filterFn: "equals",
            size: 60,
        }),
        columnHelper.accessor("email", {
            header: ({ column }) => (
                <SortButton column={column}>{t("accessLogs.columns.subscription")}</SortButton>
            ),
            cell: info => (
                <ClickToCopy value={info.getValue()}>
                    <span className="font-mono text-xs truncate max-w-[180px]">{info.getValue()}</span>
                </ClickToCopy>
            ),
            size: 160,
        }),
        columnHelper.accessor("source_ip", {
            header: ({ column }) => (
                <SortButton column={column}>{t("accessLogs.columns.sourceIp")}</SortButton>
            ),
            cell: info => (
                <ClickToCopy value={info.getValue()}>
                    <span className="font-mono text-xs text-muted-foreground">{info.getValue()}</span>
                </ClickToCopy>
            ),
            size: 120,
        }),
        columnHelper.accessor("domain", {
            header: ({ column }) => (
                <SortButton column={column}>{t("accessLogs.columns.domain")}</SortButton>
            ),
            cell: info => (
                <ClickToCopy value={info.getValue()}>
                    <span className="font-mono text-xs truncate max-w-[180px]">{info.getValue()}</span>
                </ClickToCopy>
            ),
            size: 200,
        }),
        columnHelper.accessor("port", {
            header: () => t("accessLogs.columns.port"),
            cell: info => (
                <span className="font-mono text-xs text-muted-foreground">{info.getValue()}</span>
            ),
            size: 60,
        }),
        columnHelper.accessor(row => `${row.inbound_tag} → ${row.outbound_tag}`, {
            id: "route",
            header: () => t("accessLogs.columns.route"),
            cell: info => {
                const row = info.row.original
                return (
                    <span className="font-mono text-xs text-muted-foreground whitespace-nowrap truncate max-w-[200px]" title={`${row.inbound_tag} → ${row.outbound_tag}`}>
                        {row.inbound_tag ? `${row.inbound_tag} → ${row.outbound_tag}` : row.outbound_tag}
                    </span>
                )
            },
            size: 160,
        }),
        columnHelper.accessor("inbound_tag", {
            header: () => t("accessLogs.columns.inbound"),
            cell: info => <span className="font-mono text-xs text-muted-foreground">{info.getValue()}</span>,
            size: 100,
        }),
        columnHelper.accessor("outbound_tag", {
            header: () => t("accessLogs.columns.outbound"),
            cell: info => <span className="font-mono text-xs text-muted-foreground">{info.getValue()}</span>,
            size: 100,
        }),
    ]), [t])

    // --- Table ---
    const table = useTable({
        features,
        data: entries,
        columns,
        state: { sorting, columnFilters, columnVisibility, globalFilter },
        onSortingChange: setSorting,
        onColumnFiltersChange: setColumnFilters,
        onColumnVisibilityChange: setColumnVisibility,
        onGlobalFilterChange: setGlobalFilter,
        initialState: {
            pagination: { pageIndex: 0, pageSize: 100 },
        },
    })

    // --- Filters ---
    const networkValues = useMemo(() => [...new Set(entries.map(e => e.network))].sort(), [entries])
    const activeStatusFilter = (columnFilters.find(f => f.id === "status")?.value as string) || "all"
    const activeNetworkFilter = (columnFilters.find(f => f.id === "network")?.value as string) || "all"
    const setColumnFilter = (id: string, value: string) =>
        setColumnFilters(prev => [...prev.filter(f => f.id !== id), ...(value === "all" ? [] : [{ id, value }])])

    // The search box is not counted: it shows its own text.
    const activeFilterCount = [
        selectedNodeIds.length > 0,
        emailFilter,
        activeStatusFilter !== "all",
        activeNetworkFilter !== "all",
    ].filter(Boolean).length

    const clearFilters = () => {
        setSelectedNodeIds([])
        setEmailFilter("")
        setDebouncedEmail("")
        setColumnFilters([])
        setGlobalFilter("")
    }

    // --- CSV Export ---
    const exportCSV = () => {
        const rows = table.getFilteredRowModel().rows
        const headers = ["time", "node", "status", "network", "email", "source_ip", "domain", "port", "inbound", "outbound"]
        const csvRows = rows.map(r => {
            const d = r.original
            return [
                new Date(d.timestamp * 1000).toISOString(),
                d.node_name,
                d.status,
                d.network,
                d.email,
                d.source_ip,
                d.domain,
                d.port,
                d.inbound_tag,
                d.outbound_tag,
            ].map(csvCell).join(",")
        })
        const csv = [headers.join(","), ...csvRows].join("\n")
        const blob = new Blob([csv], { type: "text/csv" })
        const url = URL.createObjectURL(blob)
        const a = document.createElement("a")
        a.href = url
        a.download = `access-logs-${new Date().toISOString().slice(0, 10)}.csv`
        a.click()
        URL.revokeObjectURL(url)
        toast.success(t("accessLogs.exported", { count: rows.length }))
    }

    return (
        <div className="space-y-6 animate-in fade-in duration-500">
            <PageHeader
                title={t("accessLogs.title")}
                description={t("accessLogs.description")}
            />

            <div className="space-y-3">
                    <Card>
                        <CardHeader>
                            <CardTitle>{t("accessLogs.tableTitle")}</CardTitle>
                            <CardDescription className="flex flex-wrap items-center gap-x-3 gap-y-1">
                                <StatBadge label={t("accessLogs.stats.total")} value={stats.total} />
                                <StatBadge label={t("accessLogs.stats.accepted")} value={stats.accepted} className="text-success-text" />
                                <StatBadge label={t("accessLogs.stats.rejected")} value={stats.rejected} className="text-destructive-text" />
                                <StatBadge label={t("accessLogs.stats.users")} value={stats.uniqueEmails} />
                                <StatBadge label={t("accessLogs.stats.domains")} value={stats.uniqueDomains} />
                            </CardDescription>
                            <CardAction className="flex items-center gap-2">
                                {/* Columns */}
                                <DropdownMenu>
                                    <DropdownMenuTrigger asChild>
                                        <Button variant="outline" size="sm" className="h-9 gap-2">
                                            <Columns3 className="h-4 w-4" />
                                            {t("accessLogs.columnsMenu")}
                                        </Button>
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent align="end" className="w-48">
                                        {table.getAllLeafColumns()
                                            .filter(c => c.getCanHide())
                                            .map(column => (
                                                <DropdownMenuCheckboxItem
                                                    key={column.id}
                                                    checked={column.getIsVisible()}
                                                    onCheckedChange={v => column.toggleVisibility(!!v)}
                                                    className="capitalize"
                                                >
                                                    {t(`accessLogs.columnNames.${column.id}`, { defaultValue: column.id.replace(/_/g, " ") })}
                                                </DropdownMenuCheckboxItem>
                                            ))}
                                    </DropdownMenuContent>
                                </DropdownMenu>

                                <Button variant="outline" size="sm" className="h-9 gap-2" onClick={exportCSV} disabled={entries.length === 0}>
                                    <Download className="h-4 w-4" />
                                    {t("accessLogs.export")}
                                </Button>
                            </CardAction>
                        </CardHeader>
                        <CardContent>
                        {/* Toolbar */}
                        <div className="mb-4 flex flex-wrap items-center gap-2">
                            <div className="relative w-full sm:w-80">
                                <Search className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                                <Input
                                    placeholder={t("accessLogs.searchPlaceholder")}
                                    value={globalFilter}
                                    onChange={e => setGlobalFilter(e.target.value)}
                                    className="h-9 ps-9"
                                />
                            </div>

                            <FiltersMenu
                                label={t("accessLogs.filters")}
                                active={activeFilterCount}
                                clearLabel={t("accessLogs.clearFilters")}
                                onClear={clearFilters}
                            >
                                <FilterGroup label={t("accessLogs.columns.subscription")}>
                                    <SubscriptionAutocomplete
                                        value={emailFilter}
                                        onChange={handleEmailChange}
                                        onSelect={(email) => { setEmailFilter(email); setDebouncedEmail(email) }}
                                        localEmails={localEmails}
                                        placeholder={t("accessLogs.subscriptionPlaceholder")}
                                        className="h-8 w-full text-xs"
                                    />
                                </FilterGroup>
                                <FilterMultiChoice
                                    label={t("accessLogs.columns.node")}
                                    value={selectedNodeIds.map(String)}
                                    onChange={v => setSelectedNodeIds(v.map(Number))}
                                    options={accessLogNodes.map((n: Node) => ({ value: String(n.id), label: `${countryFlag(n.country_code)} ${n.name}`.trim() }))}
                                />
                                {accessLogNodes.length === 0 && <p className="text-xs text-muted-foreground">{t("accessLogs.noNodes")}</p>}
                                <FilterChoice
                                    label={t("accessLogs.columns.status")}
                                    value={activeStatusFilter}
                                    onChange={v => setColumnFilter("status", v)}
                                    options={[
                                        { value: "all", label: t("accessLogs.all") },
                                        { value: "accepted", label: t("accessLogs.status.accepted"), n: stats.accepted },
                                        { value: "rejected", label: t("accessLogs.status.rejected"), n: stats.rejected },
                                    ]}
                                />
                                <FilterChoice
                                    label={t("accessLogs.network")}
                                    value={activeNetworkFilter}
                                    onChange={v => setColumnFilter("network", v)}
                                    options={[
                                        { value: "all", label: t("accessLogs.all") },
                                        ...networkValues.map(n => ({ value: n, label: n.toUpperCase() })),
                                    ]}
                                />
                            </FiltersMenu>

                            <Badge variant="secondary" className="ms-auto h-7 gap-1.5 px-2.5 text-xs" title={t("accessLogs.liveHint")}>
                                <span className={cn("size-1.5 rounded-full bg-success", isFetching && "animate-pulse")} />
                                {t("accessLogs.live")}
                            </Badge>
                        </div>

                        <Table>
                            <TableHeader>
                                {table.getHeaderGroups().map(headerGroup => (
                                    <TableRow key={headerGroup.id}>
                                        {headerGroup.headers.map(header => (
                                            <TableHead
                                                key={header.id}
                                                className="h-9 text-xs"
                                                style={{ width: header.getSize() !== 150 ? header.getSize() : undefined }}
                                            >
                                                {header.isPlaceholder
                                                    ? null
                                                    : flexRender(header.column.columnDef.header, header.getContext())}
                                            </TableHead>
                                        ))}
                                    </TableRow>
                                ))}
                            </TableHeader>
                            <TableBody>
                                {isLoading ? (
                                    Array.from({ length: 8 }, (_, i) => (
                                        <TableRow key={i} aria-hidden={i > 0}>
                                            {table.getVisibleLeafColumns().map((c, ci) => (
                                                <TableCell key={c.id} className="py-2.5">
                                                    {i === 0 && ci === 0 && <span className="sr-only">{t("accessLogs.loading")}</span>}
                                                    <Skeleton className="h-4 w-full max-w-24" />
                                                </TableCell>
                                            ))}
                                        </TableRow>
                                    ))
                                ) : table.getRowModel().rows.length === 0 ? (
                                    <TableRow>
                                        <TableCell colSpan={columns.length} className="h-32 text-center">
                                            <div className="flex flex-col items-center gap-2 text-muted-foreground">
                                                <HiOutlineExclamationCircle className="w-8 h-8 opacity-50" />
                                                {entries.length === 0
                                                    ? (
                                                        <>
                                                            <span>{t("accessLogs.empty.title")}</span>
                                                            <span className="text-xs">{t("accessLogs.empty.hint")}</span>
                                                        </>
                                                    ) : (
                                                        <>
                                                            <span>{t("accessLogs.empty.noMatch")}</span>
                                                            <Button variant="ghost" size="sm" onClick={clearFilters}>{t("accessLogs.empty.clearFilters")}</Button>
                                                        </>
                                                    )}
                                            </div>
                                        </TableCell>
                                    </TableRow>
                                ) : (
                                    table.getRowModel().rows.map(row => (
                                        <TableRow key={row.id} className="h-8">
                                            {row.getVisibleCells().map(cell => (
                                                <TableCell key={cell.id} className="py-1.5">
                                                    {flexRender(cell.column.columnDef.cell, cell.getContext())}
                                                </TableCell>
                                            ))}
                                        </TableRow>
                                    ))
                                )}
                            </TableBody>
                        </Table>

                        {/* Pagination */}
                        {table.getPageCount() > 1 && (
                            <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
                                <div className="text-xs text-muted-foreground">
                                    {t("accessLogs.pagination.page", { page: table.state.pagination.pageIndex + 1, total: table.getPageCount() })}
                                    {" "}{t("accessLogs.pagination.entries", { count: table.getFilteredRowModel().rows.length })}
                                </div>
                                <div className="flex items-center gap-1">
                                    <span id="al-per-page" className="me-1 text-xs text-muted-foreground">{t("accessLogs.pagination.perPage")}</span>
                                    <Select
                                        value={table.state.pagination.pageSize.toString()}
                                        onValueChange={v => table.setPageSize(Number(v))}
                                    >
                                        <SelectTrigger aria-labelledby="al-per-page" className="me-2 h-9 w-[76px] text-xs">
                                            <SelectValue />
                                        </SelectTrigger>
                                        <SelectContent>
                                            {[50, 100, 200].map(size => (
                                                <SelectItem key={size} value={size.toString()}>{size}</SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                    <Button
                                        variant="outline"
                                        size="icon"
                                        className="h-9 w-9"
                                        aria-label={t("accessLogs.pagination.previous")}
                                        onClick={() => table.previousPage()}
                                        disabled={!table.getCanPreviousPage()}
                                    >
                                        <HiOutlineChevronLeft className="h-4 w-4 rtl:rotate-180" />
                                    </Button>
                                    <Button
                                        variant="outline"
                                        size="icon"
                                        className="h-9 w-9"
                                        aria-label={t("accessLogs.pagination.next")}
                                        onClick={() => table.nextPage()}
                                        disabled={!table.getCanNextPage()}
                                    >
                                        <HiOutlineChevronRight className="h-4 w-4 rtl:rotate-180" />
                                    </Button>
                                </div>
                            </div>
                        )}
                        </CardContent>
                    </Card>
            </div>
        </div>
    )
}

// --- Utility Components ---

function SortButton({ column, children }: { column: { getIsSorted: () => false | "asc" | "desc"; toggleSorting: (desc?: boolean) => void }; children: React.ReactNode }) {
    const sorted = column.getIsSorted()
    return (
        <button
            type="button"
            className="flex items-center gap-1 hover:text-foreground transition-colors -ms-1 px-1"
            onClick={() => column.toggleSorting(sorted === "asc")}
        >
            {children}
            {sorted === "asc" ? (
                <ArrowUp className="w-3.5 h-3.5" />
            ) : sorted === "desc" ? (
                <ArrowDown className="w-3.5 h-3.5" />
            ) : (
                <ArrowUpDown className="w-3.5 h-3.5 opacity-30" />
            )}
        </button>
    )
}

function ClickToCopy({ value, children }: { value: string; children: React.ReactNode }) {
    const { t } = useTranslation("logs")
    return (
        <button
            type="button"
            className="flex items-center gap-1 group cursor-pointer bg-transparent border-none p-0 text-start"
            onClick={() => {
                void copyToClipboard(value).then((ok) => (ok ? toast.success(t("accessLogs.copied", { value })) : toast.error(t("accessLogs.copyFailed"))))
            }}
        >
            {children}
            <Copy className="w-3 h-3 text-muted-foreground/0 group-hover:text-muted-foreground transition-colors shrink-0" />
        </button>
    )
}

function StatBadge({ label, value, className }: { label: string; value: number; className?: string }) {
    return (
        <div className="flex items-center gap-1.5 text-muted-foreground">
            <span>{label}</span>
            <span className={cn("font-semibold tabular-nums text-foreground", className)}>{value.toLocaleString(intlLocale())}</span>
        </div>
    )
}
