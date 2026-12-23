import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { advancedPage, goKeys, navItemLabel, palettePages } from "@/components/layouts/nav-config"
import { useMode } from "@/lib/queries"
import { IS_MAC, MOD_KEY } from "@/lib/platform"
import { useCommandPalette } from "@/store/command-palette-store"
import { useTranslation } from "react-i18next"
import type { TFunction } from "i18next"
import type { PanelMode, PanelRole } from "@/lib/types/setup"

interface Row {
    id: string
    label: string
    keys: string[]
    advanced?: boolean
}

const rows = (t: TFunction<"common">, role: PanelRole, mode: PanelMode): Row[] => [
    { id: "search", label: t("shortcuts.search"), keys: [MOD_KEY.trim(), "K"] },
    ...Object.entries(goKeys(role)).map(([key, href]) => {
        const page = palettePages(role, mode).find((p) => p.href === href)
        return {
            id: `go-${key}`,
            label: t("shortcuts.goTo", { page: page ? navItemLabel(page, role) : href }),
            keys: ["G", key.toUpperCase()],
            advanced: mode === "easy" && !!advancedPage(role, href),
        }
    }),
    { id: "notifications", label: t("shortcuts.notifications"), keys: [IS_MAC ? "⌥" : "Alt", "T"] },
    { id: "help", label: t("shortcuts.help"), keys: ["?"] },
]

export function ShortcutsDialog() {
    const open = useCommandPalette((s) => s.shortcutsOpen)
    const setOpen = useCommandPalette((s) => s.setShortcutsOpen)
    const { role, mode } = useMode()
    const { t } = useTranslation("common")
    return (
        <Dialog open={open} onOpenChange={setOpen}>
            <DialogContent className="max-w-sm">
                <DialogHeader>
                    <DialogTitle>{t("shortcuts.title")}</DialogTitle>
                    <DialogDescription>{t("shortcuts.description")}</DialogDescription>
                </DialogHeader>
                <ul className="space-y-2 text-sm">
                    {rows(t, role, mode).map((row) => (
                        <li key={row.id} className="flex items-center justify-between gap-4">
                            <span>
                                {row.label}
                                {row.advanced && <span className="ms-2 text-xs text-muted-foreground">{t("palette.advanced")}</span>}
                            </span>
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
