import { useTranslation } from "react-i18next"
import { ChevronLeft, ChevronRight } from "lucide-react"
import { Button } from "@/components/ui/button"

/** Page numbers with gaps: 1 2 3 … 8. */
export function pageList(page: number, pages: number): (number | "gap")[] {
    if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1)
    const nums = [...new Set([1, 2, page - 1, page, page + 1, pages])].filter((n) => n >= 1 && n <= pages).sort((a, b) => a - b)
    const out: (number | "gap")[] = []
    nums.forEach((n, i) => {
        if (i > 0 && n - nums[i - 1] > 1) out.push("gap")
        out.push(n)
    })
    return out
}

export function PhonePager({ page, perPage, total, onPage }: { page: number; perPage: number; total: number; onPage: (page: number) => void }) {
    const { t } = useTranslation("users")
    const pages = Math.max(1, Math.ceil(total / perPage))
    if (pages <= 1) return null
    return (
        <nav aria-label={t("footer.pages")} className="flex items-center justify-center gap-4 py-2">
            <Button variant="outline" size="icon" className="size-10" disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label={t("footer.previous")}><ChevronLeft className="size-4 rtl:rotate-180" /></Button>
            <span dir="ltr" className="font-mono text-[13px] text-text-secondary">{page} / {pages}</span>
            <Button variant="outline" size="icon" className="size-10" disabled={page >= pages} onClick={() => onPage(page + 1)} aria-label={t("footer.next")}><ChevronRight className="size-4 rtl:rotate-180" /></Button>
        </nav>
    )
}
