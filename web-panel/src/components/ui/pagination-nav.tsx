import { Button } from "@/components/ui/button"
import { HiOutlineChevronLeft, HiOutlineChevronRight } from "react-icons/hi"
import { cn } from "@/lib/utils"
import { useTranslation } from "react-i18next"

interface PaginationNavProps {
    page: number
    hasNextPage: boolean
    totalPages?: number
    onPageChange: (page: number) => void
    showingCount?: number
    className?: string
}

export function PaginationNav({
    page,
    hasNextPage,
    totalPages,
    onPageChange,
    showingCount,
    className,
}: PaginationNavProps) {
    const { t } = useTranslation("common")
    const hasPrevPage = page > 1

    return (
        <div className={cn("flex flex-col-reverse sm:flex-row items-center sm:justify-between gap-4 sm:gap-0 pt-4 pb-8 sm:py-4", className)}>
            <p className="text-sm text-muted-foreground text-center sm:text-start w-full sm:w-auto">
                {totalPages
                    ? t("pagination.pageOf", { page, total: totalPages })
                    : showingCount !== undefined
                        ? t("pagination.showingPage", { count: showingCount, page })
                        : t("pagination.page", { page })}
            </p>
            <div className="flex items-center justify-between sm:justify-end gap-2 w-full sm:w-auto">
                <Button
                    variant="outline"
                    size="sm"
                    onClick={() => onPageChange(page - 1)}
                    disabled={!hasPrevPage}
                >
                    <HiOutlineChevronLeft className="w-4 h-4 me-1 rtl:rotate-180" />
                    {t("pagination.previous")}
                </Button>
                <Button
                    variant="outline"
                    size="sm"
                    onClick={() => onPageChange(page + 1)}
                    disabled={!hasNextPage}
                >
                    {t("pagination.next")}
                    <HiOutlineChevronRight className="w-4 h-4 ms-1 rtl:rotate-180" />
                </Button>
            </div>
        </div>
    )
}
