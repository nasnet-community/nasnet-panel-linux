import { createContext, useContext, useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { Button, DropdownMenuRadioGroup, DropdownMenuRadioItem, ToggleGroup, ToggleGroupItem } from "@nasnet-community/ui"
import {
    Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog"
import { useMode, useSetMode } from "@/lib/queries"
import { toast } from "@/lib/toast"
import type { PanelMode, PanelRole } from "@/lib/types/setup"
import { advancedInUse, readAdvancedState, type InUse } from "./advanced-in-use"

interface ModeSwitch {
    role: PanelRole
    mode: PanelMode
    busy: boolean
    /** Asks first when something Easy doesn't show is in use. */
    choose: (mode: PanelMode) => Promise<void>
}

const ModeSwitchContext = createContext<ModeSwitch | null>(null)

export function useModeSwitch(): ModeSwitch {
    const value = useContext(ModeSwitchContext)
    if (!value) throw new Error("useModeSwitch must be used within ModeSwitchProvider")
    return value
}

export function ModeSwitchProvider({ children }: { children: ReactNode }) {
    const { t } = useTranslation("layout")
    const { role, mode } = useMode()
    const setMode = useSetMode()
    const [looking, setLooking] = useState(false)
    const [asking, setAsking] = useState(false)
    // Kept after closing, so the list doesn't empty while the dialog fades.
    const [inUse, setInUse] = useState<InUse[]>([])
    const [unread, setUnread] = useState("")
    const busy = looking || setMode.isPending

    const save = (next: PanelMode) => setMode.mutate(next, {
        onSuccess: () => {
            setAsking(false)
            toast.success(t(`mode.${next}On`), { description: t(`mode.${next}OnDetail`) })
        },
        onError: (error) => toast.error(t("mode.failed"), { description: error.message }),
    })

    const choose = async (next: PanelMode) => {
        if (next === mode || busy) return
        if (next === "easy" && role === "router") {
            setLooking(true)
            const state = await readAdvancedState()
            const found = advancedInUse(state, t)
            const pages = (state.unread ?? []).map((page) => t(`nav.${page}`)).join(t("mode.inUse.comma"))
            setLooking(false)
            if (found.length > 0 || pages) {
                setInUse(found)
                setUnread(pages)
                setAsking(true)
                return
            }
        }
        save(next)
    }

    return (
        <ModeSwitchContext value={{ role, mode, busy, choose }}>
            {children}
            <Dialog open={asking} onOpenChange={setAsking}>
                <DialogContent className="max-w-[480px]">
                    <DialogHeader className="pe-8 text-start">
                        <DialogTitle>{inUse.length > 0 ? t("mode.inUse.title", { count: inUse.length }) : t("mode.inUse.titleUnread")}</DialogTitle>
                        <DialogDescription>{inUse.length > 0 ? t("mode.inUse.description") : t("mode.inUse.unread", { pages: unread })}</DialogDescription>
                    </DialogHeader>
                    {inUse.length > 0 && <ul className="-mt-4 divide-y divide-border border-b border-border">
                        {inUse.map((item) => (
                            <li key={item.id} className="flex items-center justify-between gap-4 py-3">
                                <span className="min-w-0">
                                    <span className="block font-medium">{item.title}</span>
                                    <span className="block text-sm text-text-secondary"><bdi>{item.detail}</bdi></span>
                                </span>
                                <span className="shrink-0 text-sm text-muted-foreground">{item.where}</span>
                            </li>
                        ))}
                    </ul>}
                    {inUse.length > 0 && unread && <p className="text-sm text-text-secondary">{t("mode.inUse.unread", { pages: unread })}</p>}
                    <DialogFooter className="max-sm:gap-2">
                        <Button variant="outline" className="max-md:h-11" onClick={() => setAsking(false)} disabled={busy}>{t("mode.inUse.stay")}</Button>
                        <Button className="max-md:h-11" onClick={() => save("easy")} loading={busy}>{t("mode.inUse.go")}</Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </ModeSwitchContext>
    )
}

const MODES: PanelMode[] = ["easy", "advanced"]

function ModeHint({ mode }: { mode: PanelMode }) {
    const { t } = useTranslation("layout")
    return <p className="mt-2 text-xs text-text-secondary">{t(`mode.${mode}Hint`)}</p>
}

/** Easy or Advanced inside the account menu, reachable with the arrow keys like its other rows. */
export function ModeMenuRows() {
    const { t } = useTranslation("layout")
    const { mode, busy, choose } = useModeSwitch()
    return (
        <div className="px-2.5 pt-2 pb-2.5">
            <DropdownMenuRadioGroup
                value={mode}
                onValueChange={(next) => void choose(next as PanelMode)}
                aria-label={t("mode.label")}
                className="grid grid-cols-2 gap-0.5 rounded-lg border border-border p-[3px]"
            >
                {MODES.map((m) => (
                    <DropdownMenuRadioItem
                        key={m}
                        value={m}
                        disabled={busy}
                        className="justify-center rounded-md px-2 py-1.5 ps-2 text-sm font-medium data-[state=checked]:bg-accent data-[state=checked]:font-semibold [&>span:first-child]:hidden"
                    >
                        {t(`mode.${m}`)}
                    </DropdownMenuRadioItem>
                ))}
            </DropdownMenuRadioGroup>
            <ModeHint mode={mode} />
        </div>
    )
}

/** The same choice in the phone menu. */
export function ModePicker() {
    const { t, i18n } = useTranslation("layout")
    const { mode, busy, choose } = useModeSwitch()
    return (
        <div>
            <ToggleGroup
                dir={i18n.dir()}
                type="single"
                value={mode}
                // Pressing the chosen one again gives "", which isn't a mode.
                onValueChange={(next) => next && void choose(next as PanelMode)}
                disabled={busy}
                aria-label={t("mode.label")}
                className="grid w-full grid-cols-2 rounded-lg bg-transparent p-[3px]"
            >
                {MODES.map((m) => (
                    <ToggleGroupItem
                        key={m}
                        value={m}
                        className="h-11 rounded-md data-[state=on]:bg-accent data-[state=on]:font-semibold data-[state=on]:shadow-none"
                    >
                        {t(`mode.${m}`)}
                    </ToggleGroupItem>
                ))}
            </ToggleGroup>
            <ModeHint mode={mode} />
        </div>
    )
}
