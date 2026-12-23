import { useRef, useState } from "react"
import { RotateCw } from "lucide-react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { useConfirm } from "@/components/ui/confirm-dialog"
import { restartServer } from "@/lib/api/backup"
import { settingsApi } from "@/lib/api/settings"
import { toast } from "@/lib/toast"
import { cn } from "@/lib/utils"
import { pendingCards, type Ctx } from "./catalog"

/** Restarts the panel, then reloads the page once a new process answers. */
function useRestartPanel(waiting: string[], startedAt?: string) {
    const { t } = useTranslation("settings")
    const confirm = useConfirm()
    const [restarting, setRestarting] = useState(false)
    const timer = useRef<ReturnType<typeof setInterval>>(undefined)

    const restart = async () => {
        const ok = await confirm({
            title: t("header.restartTitle"),
            description: `${waiting.length ? `${t("header.restartWaiting", { cards: waiting.join(t("catalog.listSep")) })} ` : ""}${t("header.restartText")}`,
            confirmLabel: t("header.restartConfirm"),
            // Everything goes down for a few seconds, so the button says so in red.
            variant: "destructive",
        })
        if (!ok) return
        // the start time to wait past; read it now if the page hasn't yet
        let before = startedAt
        if (!before) {
            try { before = (await settingsApi.getStatus()).hub.started_at } catch { /* the poll below still waits for an answer */ }
        }
        try {
            const res = await restartServer()
            if (!res.success) {
                toast.error(t("header.restartFailed"), { description: res.error })
                return
            }
        } catch {
            // the connection can drop as the panel goes down; wait for it anyway
        }
        setRestarting(true)
        toast.info(t("header.restarting"), { description: t("header.restartingText") })
        const started = Date.now()
        let warned = false
        clearInterval(timer.current)
        timer.current = setInterval(async () => {
            try {
                // the old process may still answer for a moment; a new start time is the new one
                const st = await settingsApi.getStatus()
                if (before ? st.hub.started_at !== before : Date.now() - started > 5000) {
                    clearInterval(timer.current)
                    window.location.reload()
                }
            } catch {
                // still down
            }
            if (!warned && Date.now() - started > 90_000) {
                warned = true
                toast.error(t("header.notBack", { count: 90 }), { description: t("header.notBackText") })
            }
        }, 2000)
    }
    return { restart, restarting }
}

export function SettingsHeader({ ctx, phone, easy }: { ctx: Ctx; phone: boolean; easy: boolean }) {
    const { t } = useTranslation("settings")
    const s = ctx.status
    const waiting = pendingCards(s).map(c => c.title)
    const { restart, restarting } = useRestartPanel(waiting, s?.hub.started_at)

    const chip = waiting.length > 0 && (
        <span className="inline-flex h-8 items-center gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 text-xs font-medium text-amber-600 dark:text-amber-500">
            <span className="size-1.5 rounded-full bg-amber-500" aria-hidden />
            {t("header.pending")} · <span className="font-semibold">{waiting.join(t("catalog.listSep"))}</span>
        </span>
    )
    return (
        <div className="space-y-3">
            <div className="flex min-h-8 items-center justify-between gap-4">
                <h1 className="text-xl font-semibold leading-tight">{t("page.title")}</h1>
                <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
                    {!phone && chip}
                    {/* Easy offers a restart only when a change waits for one. */}
                    {(!easy || waiting.length > 0) && <Button
                        variant="outline" size="sm" onClick={() => void restart()} disabled={restarting}
                        className={cn("h-8 gap-1.5 max-md:h-11", waiting.length > 0 && "border-amber-500/50 text-amber-600 hover:text-amber-600 dark:text-amber-500 dark:hover:text-amber-500")}
                    >
                        <RotateCw className={cn("size-3.5", restarting && "animate-spin")} />{t("header.restartServer")}
                    </Button>}
                </div>
            </div>
            {phone && chip}
        </div>
    )
}
