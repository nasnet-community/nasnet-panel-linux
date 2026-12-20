import { useTranslation } from "react-i18next"
import { Search } from "lucide-react"
import { Button, Kbd } from "@nasnet-community/ui"

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform)

/**
 * Search box at the top right. It opens the search palette rather than taking
 * text itself, and shows the shortcut that does the same. Phones get an icon.
 */
export function SearchField({ onOpen }: { onOpen: () => void }) {
    const { t } = useTranslation("layout")
    const shortcut = isMac ? "⌘ K" : "Ctrl K"
    return (
        <>
            <button
                type="button"
                onClick={onOpen}
                aria-label={t("search")}
                aria-keyshortcuts={isMac ? "Meta+K" : "Control+K"}
                className="hidden h-8 w-56 items-center gap-2 rounded-md border border-border bg-surface-alt px-2.5 text-sm text-muted-foreground transition-colors hover:border-ring/40 hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/30 focus-visible:outline-none md:flex lg:w-64"
            >
                <Search className="size-4 shrink-0" aria-hidden />
                <span className="flex-1 truncate text-start">{t("searchPlaceholder")}</span>
                <Kbd dir="ltr" className="shrink-0">{shortcut}</Kbd>
            </button>
            <Button variant="ghost" size="icon" className="md:hidden" aria-label={t("search")} onClick={onOpen}>
                <Search />
            </Button>
        </>
    )
}
