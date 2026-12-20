import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { Card, Pagination, SectionHeader } from "@nasnet-community/ui"
import { Download, RefreshCw, SlidersHorizontal } from "lucide-react"
import { Button } from "@/components/ui/button"
import { useConfirm } from "@/components/ui/confirm-dialog"
import { QueryError } from "@/components/ui/query-error"
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { CreateManualSubscriptionDialog } from "@/components/subscription/create-manual-subscription-dialog"
import { EmptyList } from "@/components/users-list/empty-list"
import { downloadUsersCsv } from "@/components/users-list/export"
import { FiltersPanel } from "@/components/users-list/filters-panel"
import { GroupChips, GroupTabs } from "@/components/users-list/group-tabs"
import { SelectionBar } from "@/components/users-list/selection-bar"
import { banCopy, unbanCopy, useUserRowActions } from "@/components/users-list/use-row-actions"
import { PER_PAGE_OPTIONS, filterCount, toListParams, useUsersView } from "@/components/users-list/use-users-view"
import { UsersCards } from "@/components/users-list/users-cards"
import { PhonePager } from "@/components/users-list/users-footer"
import { UsersTable } from "@/components/users-list/users-table"
import { PhoneSort, SearchBox, UsersToolbar } from "@/components/users-list/users-toolbar"
import { useIsMobile } from "@/hooks/use-is-mobile"
import { useBulkBan, useBulkUnban, useUsers } from "@/lib/queries"
import { cn } from "@/lib/utils"
import { useUsersStore } from "@/store/users-store"
import type { UserListItem } from "@/lib/types"

export default function UsersPage() {
    const { t } = useTranslation("users")
    const isMobile = useIsMobile()
    const { view, perPage, scopeKey, setGroup, setSearch, setFilters, clearFilters, setSort, setSortTo, setPage, setPerPage } = useUsersView()
    const pageSize = isMobile ? 25 : perPage
    const { data, isPending, isFetching, isError, error, refetch } = useUsers(toListParams(view, pageSize))
    const users = data?.users ?? []
    const total = data?.total ?? 0
    const pages = Math.max(1, Math.ceil(total / pageSize))

    // A filter change can leave the page past the end: step back to the last page.
    useEffect(() => {
        if (data && view.page > pages) setPage(pages, { replace: true })
    }, [data, view.page, pages, setPage])

    const { selected, toggle, setMany, clear } = useUsersStore()
    useEffect(() => {
        clear()
    }, [scopeKey, clear])
    const onToggle = (u: UserListItem) => toggle(u.id, u.is_banned)

    const row = useUserRowActions()
    const confirm = useConfirm()
    const bulkBan = useBulkBan()
    const bulkUnban = useBulkUnban()
    const banIds = [...selected].filter(([, banned]) => !banned).map(([id]) => id)
    const unbanIds = [...selected].filter(([, banned]) => banned).map(([id]) => id)
    const onBulkBan = async () => {
        if (banIds.length === 0) return
        const ok = await confirm({ title: t("page.bulkBanTitle", { count: banIds.length }), description: banCopy(), confirmLabel: t("actions.ban"), variant: "destructive" })
        if (ok) bulkBan.mutate(banIds, { onSuccess: clear })
    }
    const onBulkUnban = async () => {
        if (unbanIds.length === 0) return
        const ok = await confirm({ title: t("page.bulkUnbanTitle", { count: unbanIds.length }), description: unbanCopy(), confirmLabel: t("actions.unban") })
        if (ok) bulkUnban.mutate(unbanIds, { onSuccess: clear })
    }

    const [sheetOpen, setSheetOpen] = useState(false)
    const empty = <EmptyList view={view} onClearSearch={() => setSearch("")} onClearFilters={clearFilters} />
    const errorCard = (
        <QueryError
            title={t("page.loadError")}
            description={error instanceof Error ? error.message : t("page.requestFailed")}
            onRetry={() => refetch()}
            isRetrying={isFetching}
        />
    )
    const overlays = (
        <>
            <SelectionBar
                count={selected.size}
                canBan={banIds.length > 0}
                canUnban={unbanIds.length > 0}
                busy={bulkBan.isPending || bulkUnban.isPending}
                onBan={onBulkBan}
                onUnban={onBulkUnban}
                onExport={() => downloadUsersCsv(view, [...selected.keys()])}
                onClear={clear}
            />
            {row.dialogs}
            <CreateManualSubscriptionDialog />
        </>
    )

    if (isMobile) {
        return (
            <div className="flex flex-col gap-3 pb-[calc(env(safe-area-inset-bottom)+4.5rem)]">
                <div className="flex h-10 items-center justify-between">
                    <h1 className="sr-only">{t("page.title")}</h1>
                    <Button variant="outline" size="icon" className="relative size-10" onClick={() => setSheetOpen(true)} aria-label={t("page.filtersAndSort")}>
                        <SlidersHorizontal className="size-[18px]" />
                        {filterCount(view) > 0 && <span className="absolute end-1.5 top-1.5 size-2 rounded-full bg-foreground" />}
                    </Button>
                </div>
                <SearchBox value={view.q} onChange={setSearch} placeholder={t("page.searchPhone")} className="h-11 rounded-[10px]" />
                <GroupChips value={view.group} counts={data?.groups} onChange={setGroup} />
                {isError ? errorCard : <UsersCards users={users} loading={isPending} selected={selected} onToggle={onToggle} empty={empty} />}
                {!isError && <PhonePager page={view.page} perPage={pageSize} total={total} onPage={setPage} />}
                <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
                    <SheetContent side="bottom" className="max-h-[85vh] overflow-y-auto rounded-t-2xl">
                        <SheetHeader><SheetTitle>{t("page.filters")}</SheetTitle></SheetHeader>
                        <div className="flex flex-col gap-5 px-4 pb-6">
                            <PhoneSort view={view} onSortTo={setSortTo} />
                            <FiltersPanel value={view} onChange={setFilters} onClear={clearFilters} footer={<Button size="sm" onClick={() => setSheetOpen(false)}>{t("page.done")}</Button>} />
                        </div>
                    </SheetContent>
                </Sheet>
                {overlays}
            </div>
        )
    }

    return (
        <div className="flex flex-col gap-4 animate-in fade-in duration-300">
            <h1 className="sr-only">{t("page.title")}</h1>
            <Card className="gap-4 p-6">
                <SectionHeader
                    title={t("page.title")}
                    actions={
                        <>
                            <Button variant="outline" size="sm" className="gap-2" onClick={() => downloadUsersCsv(view)}>
                                <Download className="size-4" />{t("page.exportCsv")}
                            </Button>
                            <Button variant="outline" size="icon" className="size-8" onClick={() => refetch()} disabled={isFetching} aria-label={t("page.refresh")}>
                                <RefreshCw className={cn("size-4", isFetching && "animate-spin")} />
                            </Button>
                        </>
                    }
                />
                <GroupTabs value={view.group} counts={data?.groups} onChange={setGroup} />
                <UsersToolbar view={view} onSearch={setSearch} onFilters={setFilters} onClearFilters={clearFilters} />
                {isError ? errorCard : (
                    <UsersTable
                        users={users}
                        loading={isPending}
                        skeletonRows={pageSize}
                        group={view.group}
                        sort={view.sort}
                        order={view.order}
                        onSort={setSort}
                        selected={selected}
                        onToggle={onToggle}
                        onTogglePage={(list, select) => setMany(list.map((u) => [u.id, u.is_banned]), select)}
                        actions={row.actions}
                        empty={empty}
                    />
                )}
                {!isError && total > 0 && (
                    <Pagination
                        variant="numbered"
                        page={view.page}
                        pageSize={pageSize}
                        total={total}
                        onPageChange={setPage}
                        pageSizeOptions={[...PER_PAGE_OPTIONS]}
                        onPageSizeChange={setPerPage}
                        labels={{
                            range: (from, to, n) => t("footer.rangePlain", { from, to, total: n }),
                            perPage: t("footer.rowsPerPage"),
                            previous: t("footer.previous"),
                            next: t("footer.next"),
                            goTo: (n) => t("footer.goTo", { page: n }),
                        }}
                    />
                )}
            </Card>
            {overlays}
        </div>
    )
}
