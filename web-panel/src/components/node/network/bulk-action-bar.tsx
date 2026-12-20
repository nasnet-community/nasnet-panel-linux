import { AnimatePresence, motion } from "framer-motion"
import { useEffect } from "react"
import { useTranslation } from "react-i18next"
import { cn } from "@/lib/utils"
import { HiOutlineBan, HiOutlineStatusOnline, HiOutlineTrash, HiOutlineX } from "react-icons/hi"
import { Loader2, Power } from "lucide-react"

interface BulkActionBarProps {
    count: number
    onCancel: () => void
    onDisable: () => void
    onEnable: () => void
    onDelete: () => void
    /** When given, a Test action (key T) joins the bar; loading via actionLoading === "bulk-test". */
    onTest?: () => void
    /** aria-label for the toolbar. Defaults to the inbound wording. */
    label?: string
    actionLoading: string | null
}

export function BulkActionBar({ count, onCancel, onDisable, onEnable, onDelete, onTest, label, actionLoading }: BulkActionBarProps) {
    const { t } = useTranslation("nodeNet")
    const toolbarLabel = label ?? t("bulkBar.inboundActions")
    useEffect(() => {
        if (count === 0) return
        const onKey = (e: KeyboardEvent) => {
            const tag = (e.target as HTMLElement | null)?.tagName
            if (tag === "INPUT" || tag === "TEXTAREA") return
            if (e.key.toLowerCase() === "d" && !e.metaKey && !e.ctrlKey) { e.preventDefault(); onDisable() }
            else if (e.key.toLowerCase() === "e" && !e.metaKey && !e.ctrlKey) { e.preventDefault(); onEnable() }
            else if (e.key.toLowerCase() === "t" && !e.metaKey && !e.ctrlKey && onTest) { e.preventDefault(); onTest() }
            else if (e.key === "Backspace" && !e.metaKey && !e.ctrlKey) { e.preventDefault(); onDelete() }
        }
        window.addEventListener("keydown", onKey)
        return () => window.removeEventListener("keydown", onKey)
    }, [count, onDisable, onEnable, onDelete, onTest])

    return (
        <AnimatePresence>
            {count > 0 && (
                <>
                    {/* Desktop — floating dock */}
                    <motion.div
                        initial={{ y: 40, opacity: 0 }}
                        animate={{ y: 0, opacity: 1 }}
                        exit={{ y: 40, opacity: 0 }}
                        transition={{ type: "spring", stiffness: 400, damping: 32 }}
                        role="toolbar"
                        aria-label={toolbarLabel}
                        className="hidden md:flex fixed left-1/2 -translate-x-1/2 z-50 items-stretch rounded-2xl border border-white/10 bg-background/85 backdrop-blur-xl shadow-2xl shadow-black/40 overflow-hidden"
                        style={{ bottom: "max(2rem, env(safe-area-inset-bottom))" }}
                    >
                        {/* Info cell */}
                        <div className="flex items-center gap-2.5 px-4 py-3 bg-primary/10">
                            <div className="flex items-center justify-center w-6 h-6 rounded-full bg-primary text-primary-foreground text-xs font-bold font-mono tabular-nums">
                                {count}
                            </div>
                            <span className="text-[12px] font-semibold uppercase tracking-[0.15em] text-foreground/80">{t("bulkBar.selected")}</span>
                            <button
                                onClick={onCancel}
                                aria-label={t("bulkBar.clearSelectionEsc")}
                                className="ms-1 w-6 h-6 rounded-md hover:bg-muted/60 flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            >
                                <HiOutlineX className="w-3.5 h-3.5" />
                            </button>
                        </div>

                        {/* Primary actions */}
                        <div className="flex items-center gap-1 px-2 py-2 border-s border-white/10">
                            <DockAction
                                label={t("bulkBar.disable")}
                                kbd="D"
                                icon={HiOutlineBan}
                                onClick={onDisable}
                                loading={actionLoading === "bulk-disable"}
                                color="amber"
                            />
                            <DockAction
                                label={t("bulkBar.enable")}
                                kbd="E"
                                icon={Power}
                                onClick={onEnable}
                                loading={actionLoading === "bulk-enable"}
                                color="emerald"
                            />
                            {onTest && (
                                <DockAction
                                    label={t("bulkBar.test")}
                                    kbd="T"
                                    icon={HiOutlineStatusOnline}
                                    onClick={onTest}
                                    loading={actionLoading === "bulk-test"}
                                    color="sky"
                                />
                            )}
                        </div>

                        {/* Destructive — separated */}
                        <div className="flex items-center px-2 py-2 border-s border-red-500/20 bg-red-500/[0.04]">
                            <DockAction
                                label={t("bulkBar.delete")}
                                kbd="⌫"
                                icon={HiOutlineTrash}
                                onClick={onDelete}
                                loading={actionLoading === "bulk-delete"}
                                color="red"
                                destructive
                            />
                        </div>
                    </motion.div>

                    {/* Mobile — full-width bottom sheet */}
                    <motion.div
                        initial={{ y: "100%" }}
                        animate={{ y: 0 }}
                        exit={{ y: "100%" }}
                        transition={{ type: "spring", stiffness: 400, damping: 32 }}
                        role="toolbar"
                        aria-label={toolbarLabel}
                        className="md:hidden fixed inset-x-0 z-50 bg-background/95 backdrop-blur-xl border-t border-white/10 shadow-2xl shadow-black/40"
                        style={{ bottom: 0, paddingBottom: "max(1rem, env(safe-area-inset-bottom))" }}
                    >
                        <div className="px-4 pt-3 pb-2 flex items-center justify-between">
                            <div className="flex items-center gap-2">
                                <div className="flex items-center justify-center w-7 h-7 rounded-full bg-primary text-primary-foreground text-sm font-bold font-mono tabular-nums">
                                    {count}
                                </div>
                                <span className="text-xs font-semibold uppercase tracking-[0.15em] text-foreground/80">{t("bulkBar.selected")}</span>
                            </div>
                            <button
                                onClick={onCancel}
                                aria-label={t("bulkBar.clearSelection")}
                                className="text-xs text-muted-foreground hover:text-foreground px-2 py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-md"
                            >
                                {t("bulkBar.cancel")}
                            </button>
                        </div>
                        <div className={cn("grid gap-2 px-3 pb-3", onTest ? "grid-cols-4" : "grid-cols-3")}>
                            <SheetAction label={t("bulkBar.disable")} icon={HiOutlineBan} onClick={onDisable} loading={actionLoading === "bulk-disable"} color="amber" />
                            <SheetAction label={t("bulkBar.enable")} icon={Power} onClick={onEnable} loading={actionLoading === "bulk-enable"} color="emerald" />
                            {onTest && <SheetAction label={t("bulkBar.test")} icon={HiOutlineStatusOnline} onClick={onTest} loading={actionLoading === "bulk-test"} color="sky" />}
                            <SheetAction label={t("bulkBar.delete")} icon={HiOutlineTrash} onClick={onDelete} loading={actionLoading === "bulk-delete"} color="red" destructive />
                        </div>
                    </motion.div>
                </>
            )}
        </AnimatePresence>
    )
}

function DockAction({ label, kbd, icon: Icon, onClick, loading, color, destructive }: {
    label: string
    kbd: string
    icon: React.ComponentType<{ className?: string }>
    onClick: () => void
    loading: boolean
    color: "amber" | "emerald" | "red" | "sky"
    destructive?: boolean
}) {
    const cm = {
        amber: "hover:bg-amber-500/15 text-amber-400 hover:text-amber-300",
        emerald: "hover:bg-emerald-500/15 text-emerald-400 hover:text-emerald-300",
        red: "hover:bg-red-500/20 text-red-400 hover:text-red-300",
        sky: "hover:bg-sky-500/15 text-sky-400 hover:text-sky-300",
    } as const
    return (
        <button
            onClick={onClick}
            disabled={loading}
            aria-label={label}
            className={cn(
                "h-9 px-3 rounded-lg flex items-center gap-2 text-xs font-bold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60 disabled:cursor-not-allowed",
                cm[color],
                destructive && "font-bold",
            )}
        >
            {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Icon className="w-3.5 h-3.5" />}
            <span>{label}</span>
            <kbd className="ms-1 hidden lg:inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded border border-white/15 bg-muted/30 text-[11px] font-mono text-muted-foreground">
                {kbd}
            </kbd>
        </button>
    )
}

function SheetAction({ label, icon: Icon, onClick, loading, color, destructive }: {
    label: string
    icon: React.ComponentType<{ className?: string }>
    onClick: () => void
    loading: boolean
    color: "amber" | "emerald" | "red" | "sky"
    destructive?: boolean
}) {
    const cm = {
        amber: "bg-amber-500/10 text-amber-400 border-amber-500/20 active:bg-amber-500/20",
        emerald: "bg-emerald-500/10 text-emerald-400 border-emerald-500/20 active:bg-emerald-500/20",
        red: "bg-red-500/10 text-red-400 border-red-500/20 active:bg-red-500/20",
        sky: "bg-sky-500/10 text-sky-400 border-sky-500/20 active:bg-sky-500/20",
    } as const
    return (
        <button
            onClick={onClick}
            disabled={loading}
            aria-label={label}
            className={cn(
                "h-11 rounded-xl border flex flex-col items-center justify-center gap-0.5 text-[12px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60",
                cm[color],
                destructive && "font-bold",
            )}
        >
            {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Icon className="w-4 h-4" />}
            {label}
        </button>
    )
}
