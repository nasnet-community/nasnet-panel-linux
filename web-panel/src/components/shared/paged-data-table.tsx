import { useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { DataTable, Pagination, sortRows, type DataTableProps, type DataTableSort } from "@nasnet-community/ui"

const PAGE_SIZES = [10, 25, 50]

/**
 * nasnet-ui DataTable with nasnet-ui Pagination under it once there are more
 * than 10 rows. Sorting happens here, over all rows, so pages follow the sort.
 */
export function PagedDataTable<T>({ rows, columns, defaultSort, ...rest }: Omit<DataTableProps<T>, "sort" | "onSortChange" | "manualSort">) {
    const { t } = useTranslation("common")
    const [sort, setSort] = useState<DataTableSort | null>(defaultSort ?? null)
    const [page, setPage] = useState(1)
    const [pageSize, setPageSize] = useState(PAGE_SIZES[0])

    const sorted = useMemo(() => {
        const col = sort && columns.find(c => c.key === sort.key)
        return col?.sortValue ? sortRows(rows, col.sortValue, sort!.direction) : rows
    }, [rows, columns, sort])

    // A filter or search can shrink the list below the current page.
    const pages = Math.max(1, Math.ceil(sorted.length / pageSize))
    const current = Math.min(page, pages)
    const shown = sorted.slice((current - 1) * pageSize, current * pageSize)

    return (
        <div className="flex flex-col gap-3">
            <DataTable {...rest} columns={columns} rows={shown} sort={sort} onSortChange={setSort} manualSort />
            {sorted.length > PAGE_SIZES[0] && (
                <Pagination
                    variant="numbered"
                    page={current}
                    pageSize={pageSize}
                    total={sorted.length}
                    onPageChange={setPage}
                    pageSizeOptions={PAGE_SIZES}
                    onPageSizeChange={(size) => { setPageSize(size); setPage(1) }}
                    labels={{
                        range: (from, to, n) => t("pagination.range", { from, to, total: n }),
                        perPage: t("pagination.perPage"),
                        previous: t("pagination.previous"),
                        next: t("pagination.next"),
                        goTo: (n) => t("pagination.page", { page: n }),
                    }}
                />
            )}
        </div>
    )
}
