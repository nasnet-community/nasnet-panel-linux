import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { GO_KEYS, PALETTE_PAGES, navItemLabel } from "@/components/layouts/nav-config"
import { IS_MAC, MOD_KEY } from "@/lib/platform"
import { useCommandPalette } from "@/store/command-palette-store"
import { useTranslation } from "react-i18next"
import type { TFunction } from "i18next"

const rows = (t: TFunction<"common">): { id: string; label: string; keys: string[] }[] => [
    { id: "search", label: t("shortcuts.search"), keys: [MOD_KEY.trim(), "K"] },
    ...Object.entries(GO_KEYS).map(([key, href]) => {
        const page = PALETTE_PAGES.find((p) => p.href === href)
        return {
            id: `go-${key}`,
            label: t("shortcuts.goTo", { page: (page ? navItemLabel(page) : href).toLowerCase() }),
            keys: ["G", key.toUpperCase()],
        }
    }),
    { id: "notifications", label: t("shortcuts.notifications"), keys: [IS_MAC ? "⌥" : "Alt", "T"] },
    { id: "help", label: t("shortcuts.help"), keys: ["?"] },
]

export function ShortcutsDialog() {
    const open = useCommandPalette((s) => s.shortcutsOpen)
    const setOpen = useCommandPalette((s) => s.setShortcutsOpen)
    const { t } = useTranslation("common")
    return (
        <Dialog open={open} onOpenChange={setOpen}>
            <DialogContent className="max-w-sm">
                <DialogHeader>
                    <DialogTitle>{t("shortcuts.title")}</DialogTitle>
                    <DialogDescription>{t("shortcuts.description")}</DialogDescription>
                </DialogHeader>
                <ul className="space-y-2 text-sm">
                    {rows(t).map((row) => (
                        <li key={row.id} className="flex items-center justify-between gap-4">
                            <span>{row.label}</span>
                            <span className="flex items-center gap-1">
                                {row.keys.map((k) => (
                                    <kbd key={k} className="min-w-6 rounded border px-1.5 text-center font-mono text-[11px] leading-5 text-muted-foreground">{k}</kbd>
                                ))}
                            </span>
                        </li>
                    ))}
                </ul>
            </DialogContent>
        </Dialog>
    )
}
