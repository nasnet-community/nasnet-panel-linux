import { useState, useCallback, useEffect } from "react"
import { PageHeader } from "@/components/shared/page-header"
import { useTranslation } from "react-i18next"
import { ChevronLeft, ChevronRight } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuCheckboxItem,
    DropdownMenuTrigger,
    DropdownMenuSeparator,
    DropdownMenuLabel,
} from "@/components/ui/dropdown-menu"
import {
    HiOutlinePlus,
    HiOutlinePencil,
    HiOutlineTrash,
    HiOutlineLink,
    HiOutlineX,
    HiOutlineTemplate,
    HiOutlineTag,
} from "react-icons/hi"
import {
    useHostList,
    useDeleteHostMutation,
    useDuplicateHostMutation,
    useToggleHostMutation,
    useBulkUpdateHostsMutation,
    useApplyHostTemplateMutation,
    useHostTags,
    useHostTemplates,
    useNodes,
    useNodeInbounds,
} from "@/lib/queries"
import { useHostsStore } from "@/store/hosts-store"
import { HostSettingsDialog } from "@/components/host/host-settings-dialog"
import { BulkEditDialog } from "@/components/host/bulk-edit-dialog"
import { HostTemplateDialog } from "@/components/host/host-template-dialog"
import { HostFilterPanel } from "@/components/host/host-filter-panel"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { HostTable, type HostRowActions } from "@/components/host/host-table"
import { SwipeableHostCard } from "@/components/host/swipeable-host-card"
import { ConfirmDialogProvider, useConfirm } from "@/components/ui/confirm-dialog"
import type { HostWithRelations } from "@/lib/types"

const PAGE_SIZE_OPTIONS = [10, 20, 50, 100]

function HostsPageContent() {
    const { t } = useTranslation("nodes")
    const {
        statusFilter,
        hostType,
        page, setPage,
        search,
        nodeFilter,
        inboundFilter,
        tagFilter, setTagFilter,
        sortBy, sortOrder, toggleSort,
        perPage, setPerPage,
        selectedHosts, toggleSelectHost, selectAll, clearSelection,
        isMultiSelectMode, enterMultiSelectMode, exitMultiSelectMode,
        editDialog, openEditDialog, closeEditDialog,
    } = useHostsStore()

    const confirm = useConfirm()
    const [bulkEditOpen, setBulkEditOpen] = useState(false)
    const [templateDialogOpen, setTemplateDialogOpen] = useState(false)
    const [bulkTagInput, setBulkTagInput] = useState("")
    const [showBulkTagPopover, setShowBulkTagPopover] = useState(false)
    const [openSwipeId, setOpenSwipeId] = useState<number | null>(null)

    // Compute query params
    const queryParams = {
        page,
        perPage,
        search: search || undefined,
        nodeId: nodeFilter !== "all" ? parseInt(nodeFilter) : undefined,
        inboundId: inboundFilter !== "all" ? parseInt(inboundFilter) : undefined,
        disabled: statusFilter === "enabled" ? false : statusFilter === "disabled" ? true : undefined,
        hostType: hostType !== "all" ? hostType as "server" | "info" : undefined,
        tag: tagFilter !== "all" ? tagFilter : undefined,
        sortBy,
        sortOrder,
    }

    const { data, isLoading } = useHostList(queryParams)
    const { data: nodes } = useNodes()
    const { data: inbounds } = useNodeInbounds(nodeFilter !== "all" ? parseInt(nodeFilter) : 0)
    const { data: hostTags = [] } = useHostTags()
    const { data: templates = [] } = useHostTemplates()

    const deleteMutation = useDeleteHostMutation()
    const duplicateMutation = useDuplicateHostMutation()
    const toggleMutation = useToggleHostMutation()
    const bulkUpdateMutation = useBulkUpdateHostsMutation()
    const applyTemplateMutation = useApplyHostTemplateMutation()

    const hosts = data?.hosts ?? []
    const total = data?.total ?? 0
    const totalPages = Math.ceil(total / perPage)

    // Auto-correct page when it exceeds total pages (e.g. after filter/delete changes)
    useEffect(() => {
        if (totalPages > 0 && page > totalPages) {
            setPage(totalPages)
        } else if (!isLoading && hosts.length === 0 && page > 1) {
            setPage(1)
        }
    }, [totalPages, page, setPage, isLoading, hosts.length])


    async function handleDelete(host: HostWithRelations) {
        const ok = await confirm({
            title: t("hosts.delete.title"),
            description: t("hosts.delete.description", { name: host.remark || host.address || t("hosts.hostNumber", { id: host.id }) }),
            confirmLabel: t("page.delete.confirm"),
            variant: "destructive",
        })
        if (ok) deleteMutation.mutate(host.id)
    }

    async function handleBulkDelete() {
        const ids = Array.from(selectedHosts)
        const ok = await confirm({
            title: t("hosts.bulkDelete.title"),
            description: t("hosts.bulkDelete.description", { count: ids.length }),
            confirmLabel: t("hosts.bulkDelete.confirm"),
            variant: "destructive",
        })
        if (ok) {
            await Promise.all(ids.map(id => deleteMutation.mutateAsync(id)))
            clearSelection()
        }
    }

    async function handleBulkToggle(disable: boolean) {
        const ids = Array.from(selectedHosts)
        await Promise.all(ids.map(id => toggleMutation.mutateAsync({ id, isDisabled: !disable })))
        clearSelection()
    }

    function handleBulkAddTag() {
        const tag = bulkTagInput.trim().toLowerCase()
        if (!tag) return
        const ids = Array.from(selectedHosts)
        const hostsToUpdate = hosts.filter(h => ids.includes(h.id))
        hostsToUpdate.forEach(h => {
            const currentTags = h.tags || []
            if (!currentTags.includes(tag)) {
                bulkUpdateMutation.mutate({ ids: [h.id], fields: { tags: [...currentTags, tag] } })
            }
        })
        setBulkTagInput("")
        setShowBulkTagPopover(false)
        clearSelection()
    }

    function handleApplyTemplate(templateId: number) {
        const ids = Array.from(selectedHosts)
        applyTemplateMutation.mutate({ templateId, hostIds: ids }, {
            onSuccess: () => clearSelection(),
        })
    }

    const handleSwipeOpen = useCallback((id: number) => {
        setOpenSwipeId(id)
    }, [])

    const handleLongPress = useCallback((id: number) => {
        enterMultiSelectMode()
        toggleSelectHost(id)
    }, [enterMultiSelectMode, toggleSelectHost])

    const handleCtrlClick = useCallback((id: number) => {
        if (!isMultiSelectMode) enterMultiSelectMode()
        toggleSelectHost(id)
    }, [isMultiSelectMode, enterMultiSelectMode, toggleSelectHost])


    const rowActions: HostRowActions = {
        onEdit: (host) => openEditDialog(host),
        onDelete: (host) => handleDelete(host),
        onDuplicate: (host) => duplicateMutation.mutate(host.id),
        onToggle: (host) => toggleMutation.mutate({ id: host.id, isDisabled: host.is_disabled }),
        onTagClick: (tag) => setTagFilter(tag),
    }

    // Compute showing range
    const showStart = total > 0 ? (page - 1) * perPage + 1 : 0
    const showEnd = Math.min(page * perPage, total)

    return (
        <div className="space-y-6 animate-in fade-in duration-500">
            <PageHeader title={t("hosts.title")} />

            {/* Floating bulk action island */}
            {selectedHosts.size > 0 && (
                <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 animate-in slide-in-from-bottom-4 fade-in duration-200">
                    <div className="flex items-center gap-1 px-2 py-1.5 rounded-xl border border-border/60 bg-background/95 backdrop-blur-xl shadow-2xl shadow-black/20 dark:shadow-black/50 ring-1 ring-white/10">
                        {/* Selection count pill */}
                        <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-primary/10 me-1">
                            <div className="h-1.5 w-1.5 rounded-full bg-primary animate-pulse" />
                            <span className="text-xs font-semibold text-primary tabular-nums">{selectedHosts.size}</span>
                            <span className="text-xs text-primary/70">{t("hosts.selected")}</span>
                        </div>

                        <div className="h-5 w-px bg-border/60 mx-0.5" />

                        <Button variant="ghost" size="sm" className="h-8 text-xs gap-1.5 rounded-lg" onClick={() => setBulkEditOpen(true)}>
                            <HiOutlinePencil className="h-3.5 w-3.5" />
                            {t("hosts.edit")}
                        </Button>
                        <Button variant="ghost" size="sm" className="h-8 text-xs rounded-lg" onClick={() => handleBulkToggle(false)}>
                            {t("hosts.enable")}
                        </Button>
                        <Button variant="ghost" size="sm" className="h-8 text-xs rounded-lg" onClick={() => handleBulkToggle(true)}>
                            {t("hosts.disable")}
                        </Button>

                        {/* Bulk Tag */}
                        <div className="relative">
                            <Button variant="ghost" size="sm" className="h-8 text-xs gap-1.5 rounded-lg" onClick={() => setShowBulkTagPopover(!showBulkTagPopover)}>
                                <HiOutlineTag className="h-3.5 w-3.5" />
                                {t("hosts.tag")}
                            </Button>
                            {showBulkTagPopover && (
                                <div className="absolute bottom-10 left-1/2 -translate-x-1/2 z-50 p-2.5 rounded-xl border bg-popover/95 backdrop-blur-xl shadow-xl space-y-2 min-w-[200px]">
                                    <Input
                                        value={bulkTagInput}
                                        onChange={(e) => setBulkTagInput(e.target.value)}
                                        onKeyDown={(e) => { if (e.key === "Enter") handleBulkAddTag() }}
                                        placeholder={t("hosts.tagPlaceholder")}
                                        className="h-8 text-xs"
                                        autoFocus
                                    />
                                    <div className="flex gap-1.5">
                                        <Button size="sm" className="h-7 text-xs flex-1" onClick={handleBulkAddTag} disabled={!bulkTagInput.trim()}>{t("hosts.addTag")}</Button>
                                        <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => setShowBulkTagPopover(false)}>{t("page.cancel")}</Button>
                                    </div>
                                </div>
                            )}
                        </div>

                        {/* Apply Template */}
                        {templates.length > 0 && (
                            <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                    <Button variant="ghost" size="sm" className="h-8 text-xs gap-1.5 rounded-lg">
                                        <HiOutlineTemplate className="h-3.5 w-3.5" />
                                        {t("hosts.template")}
                                    </Button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="center" side="top" className="mb-2">
                                    <DropdownMenuLabel className="text-xs">{t("hosts.applyTemplate")}</DropdownMenuLabel>
                                    <DropdownMenuSeparator />
                                    {templates.map((tpl) => (
                                        <DropdownMenuCheckboxItem
                                            key={tpl.id}
                                            checked={false}
                                            onCheckedChange={() => handleApplyTemplate(tpl.id)}
                                        >
                                            {tpl.name}
                                        </DropdownMenuCheckboxItem>
                                    ))}
                                </DropdownMenuContent>
                            </DropdownMenu>
                        )}

                        <div className="h-5 w-px bg-border/60 mx-0.5" />

                        <Button variant="ghost" size="sm" className="h-8 text-xs text-destructive hover:text-destructive hover:bg-destructive/10 rounded-lg" onClick={handleBulkDelete} aria-label={t("hosts.deleteSelected")}>
                            <HiOutlineTrash className="h-3.5 w-3.5" />
                        </Button>
                        <Button variant="ghost" size="icon" className="h-8 w-8 rounded-lg text-muted-foreground hover:text-foreground" onClick={clearSelection} aria-label={t("hosts.clearSelection")}>
                            <HiOutlineX className="h-3.5 w-3.5" />
                        </Button>
                    </div>
                </div>
            )}

            <Card>
                <CardHeader>
                    <CardTitle>{t("hosts.title")}</CardTitle>
                    <CardDescription>{t("hosts.configured", { count: total })}</CardDescription>
                    <CardAction className="flex items-center gap-2">
                        <Button
                            variant="outline"
                            size="sm"
                            className="gap-1.5"
                            onClick={() => setTemplateDialogOpen(true)}
                        >
                            <HiOutlineTemplate className="h-4 w-4" />
                            {t("hosts.templates")}
                        </Button>
                        <Button variant="success"
                            size="sm"
                            className="gap-1.5"
                            onClick={() => openEditDialog(null)}
                        >
                            <HiOutlinePlus className="h-4 w-4" />
                            {t("hosts.addHost")}
                        </Button>
                    </CardAction>
                </CardHeader>
                <CardContent className="space-y-4">
                    {/* Filter Panel */}
                    <HostFilterPanel
                        nodes={nodes}
                        inbounds={inbounds}
                        hostTags={hostTags}
                    />

                    {/* Content */}
                    {isLoading && hosts.length === 0 ? (
                        /* Skeleton loading */
                        <div className="overflow-hidden rounded-md border">
                            {Array.from({ length: 6 }).map((_, ri) => (
                                <div key={ri} className="flex items-center gap-4 border-b px-3 py-3 last:border-b-0">
                                    <Skeleton className="size-4" />
                                    <Skeleton className="h-4 w-40" />
                                    <Skeleton className="h-5 w-24" />
                                    <Skeleton className="h-4 w-32" />
                                    <Skeleton className="h-4 w-28" />
                                    <Skeleton className="ms-auto h-5 w-9 rounded-full" />
                                </div>
                            ))}
                        </div>
                    ) : !isLoading && hosts.length === 0 ? (
                        /* Empty state */
                        <div className="flex flex-col items-center justify-center p-12 border border-dashed rounded-lg text-center">
                            <HiOutlineLink className="h-10 w-10 text-muted-foreground/50 mb-3" />
                            <p className="text-sm font-medium text-muted-foreground">{t("hosts.empty.title")}</p>
                            <p className="text-xs text-muted-foreground/70 mt-1">{t("hosts.empty.body")}</p>
                            <Button variant="success"
                                size="sm"
                                className="mt-4 gap-1.5"
                                onClick={() => openEditDialog(null)}
                            >
                                <HiOutlinePlus className="h-4 w-4" />
                                {t("hosts.addHost")}
                            </Button>
                        </div>
                    ) : (
                        <>
                            {/* Desktop: one table */}
                            <div className="hidden md:block">
                                <HostTable
                                    hosts={hosts}
                                    selected={selectedHosts}
                                    onToggleSelect={toggleSelectHost}
                                    onSelectAll={(ids, on) => selectAll(on ? [...new Set([...selectedHosts, ...ids])] : [...selectedHosts].filter((id) => !ids.includes(id)))}
                                    actions={rowActions}
                                    sort={{ by: sortBy, order: sortOrder }}
                                    onSort={toggleSort}
                                />
                            </div>

                            {/* Mobile: swipeable list */}
                            <div className="md:hidden space-y-2">
                                {hosts.map((host) => (
                                    <SwipeableHostCard
                                        key={host.id}
                                        host={host}
                                        isSelected={selectedHosts.has(host.id)}
                                        isMultiSelectMode={isMultiSelectMode}
                                        shouldClose={openSwipeId !== host.id && openSwipeId !== null}
                                        onOpen={handleSwipeOpen}
                                        onToggleSelect={() => toggleSelectHost(host.id)}
                                        onLongPress={handleLongPress}
                                        onEdit={() => openEditDialog(host)}
                                        onDelete={() => handleDelete(host)}
                                        onDuplicate={() => duplicateMutation.mutate(host.id)}
                                        onToggle={() => toggleMutation.mutate({ id: host.id, isDisabled: host.is_disabled })}
                                        onTagClick={(tag) => setTagFilter(tag)}
                                        onEnterMultiSelect={() => handleCtrlClick(host.id)}
                                    />
                                    ))}
                            </div>
                        </>
                    )}

                    {/* Pagination */}
                    <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                        <span className="text-xs text-muted-foreground">
                            {total > 0 && t("hosts.showing", { start: showStart, end: showEnd, total })}
                        </span>
                        <div className="flex items-center gap-2">
                            <span id="hosts-per-page" className="text-xs text-muted-foreground">{t("hosts.perPage")}</span>
                            <Select value={String(perPage)} onValueChange={(v) => setPerPage(parseInt(v))}>
                                <SelectTrigger aria-labelledby="hosts-per-page" className="h-9 w-[76px] text-xs">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    {PAGE_SIZE_OPTIONS.map((n) => (
                                        <SelectItem key={n} value={String(n)}>{n}</SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                            {totalPages > 1 && (
                                <>
                                    <span className="ms-3 me-1 text-xs text-muted-foreground tabular-nums">{t("hosts.pageOf", { page, total: totalPages })}</span>
                                    <Button variant="outline" size="icon" className="h-9 w-9" aria-label={t("hosts.previousPage")} onClick={() => setPage(page - 1)} disabled={page <= 1}>
                                        <ChevronLeft className="h-4 w-4 rtl:rotate-180" />
                                    </Button>
                                    <Button variant="outline" size="icon" className="h-9 w-9" aria-label={t("hosts.nextPage")} onClick={() => setPage(page + 1)} disabled={page >= totalPages}>
                                        <ChevronRight className="h-4 w-4 rtl:rotate-180" />
                                    </Button>
                                </>
                            )}
                        </div>
                    </div>
                </CardContent>
            </Card>

            {/* Dialogs */}
            <HostSettingsDialog
                open={editDialog.open}
                onOpenChange={(open) => { if (!open) closeEditDialog() }}
                host={editDialog.host}
                showInboundSelector
                onSuccess={closeEditDialog}
            />
            <BulkEditDialog
                open={bulkEditOpen}
                onOpenChange={setBulkEditOpen}
                selectedIds={Array.from(selectedHosts)}
                onSuccess={clearSelection}
            />
            <HostTemplateDialog
                open={templateDialogOpen}
                onOpenChange={setTemplateDialogOpen}
            />
        </div>
    )
}

export default function HostsPage() {
    return (
        <ConfirmDialogProvider>
            <HostsPageContent />
        </ConfirmDialogProvider>
    )
}
