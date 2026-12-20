import { useTranslation } from "react-i18next"
import { Skeleton } from "@/components/ui/skeleton"

/** A page-shaped placeholder: a toolbar and a table on a card, like the panel's
 *  list pages. Shown the moment a page is opened, while its code loads. */
export function PageSkeleton() {
    const { t } = useTranslation("common")
    return (
        <div role="status" aria-busy="true" className="space-y-6">
            <span className="sr-only">{t("pageLoading")}</span>
            <div className="flex items-center gap-2">
                <Skeleton className="h-9 w-full max-w-md" />
                <Skeleton className="h-9 w-24 shrink-0" />
                <Skeleton className="ms-auto h-9 w-36 shrink-0" />
            </div>
            <div className="overflow-hidden rounded-lg border bg-card">
                <div className="flex items-center gap-4 border-b px-4 py-3">
                    <Skeleton className="h-3 w-16" />
                    <Skeleton className="h-3 w-24" />
                    <Skeleton className="h-3 w-20" />
                    <Skeleton className="ms-auto h-3 w-14" />
                </div>
                {Array.from({ length: 8 }, (_, i) => (
                    <div key={i} className="flex items-center gap-4 border-b px-4 py-4 last:border-b-0">
                        <Skeleton className="h-4 w-1/4" />
                        <Skeleton className="h-4 w-1/6" />
                        <Skeleton className="h-4 w-1/5" />
                        <Skeleton className="ms-auto h-4 w-16" />
                    </div>
                ))}
            </div>
        </div>
    )
}
