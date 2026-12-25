import { useRef } from "react"
import { useTranslation } from "react-i18next"
import { Ellipsis, Globe, Hash, Target, Trash2, type LucideIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { inSetup, portOf, wayOf } from "./story"
import type { OpenDialog, TabData } from "./types"

const ITEM = "cursor-pointer items-start gap-2.5 px-2.5 py-2 max-md:min-h-11 [&_svg]:mt-0.5 [&_svg]:size-4 [&_svg]:shrink-0"

interface Item {
    icon: LucideIcon
    title: string
    /** What it is now. */
    now?: string
    dialog: OpenDialog
}

/** What hardly anybody changes, and the way to take it all away. */
export function MoreMenu({ data: { kind, view, run, open } }: { data: TabData }) {
    const { t, i18n } = useTranslation("homeVpn")
    const picked = useRef<OpenDialog | null>(null)
    const pick = (dialog: OpenDialog) => { picked.current = dialog }

    const publicIP = view.way !== "vps"
    // A port moves with a new setup, which needs somebody's name and would turn it on.
    const moves = publicIP && kind !== "switched_off" && view.people.length > 0
    const items: (Item | false | null)[] = [
        view.site && { icon: Target, title: t("fact.site"), now: view.site.name, dialog: { what: "site" } },
        moves && { icon: Hash, title: t("portPick.label"), now: String(portOf(view)), dialog: { what: "port" } },
        publicIP && (view.own_domain
            ? { icon: Globe, title: t("fact.address"), now: view.host, dialog: { what: "address" } }
            : { icon: Globe, title: t("fact.ownDomain"), dialog: { what: "address", domain: true } }),
    ]
    // While it is set up none of them can change yet.
    const shown = inSetup(view) ? [] : items.filter((item) => !!item)
    return (
        <DropdownMenu dir={i18n.dir()}>
            <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" className="max-md:size-11" aria-label={t("more")}><Ellipsis /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
                align="end"
                className="w-60"
                // Opened once the menu is gone: two at a time would fight for the focus and lock the page.
                onCloseAutoFocus={() => {
                    if (picked.current) open(picked.current)
                    picked.current = null
                }}
            >
                {shown.map(({ icon: Icon, title, now, dialog }) => (
                    <DropdownMenuItem key={dialog.what} className={ITEM} onSelect={() => pick(dialog)}>
                        <Icon aria-hidden className="text-muted-foreground" />
                        <span className="min-w-0 flex-1">
                            <span className="block">{title}</span>
                            {now && <span dir="ltr" className="block truncate text-xs text-muted-foreground rtl:text-end">{now}</span>}
                        </span>
                    </DropdownMenuItem>
                ))}
                {shown.length > 0 && <DropdownMenuSeparator />}
                <DropdownMenuItem className={`${ITEM} text-destructive-text focus:text-destructive-text`} onSelect={() => pick({ what: "remove", view, way: wayOf(view, run) })}>
                    <Trash2 aria-hidden />{t("remove.button")}
                </DropdownMenuItem>
            </DropdownMenuContent>
        </DropdownMenu>
    )
}
