import { useState } from "react"
import { Eraser, Loader2 } from "lucide-react"
import { Trans, useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { useDatabaseCleanup, useCreateBackup } from "@/lib/queries"
import type { CleanupResult } from "@/lib/api/backup"
import { DangerCard, DangerRow } from "@/components/settings-page/danger-card"
import { displayLocale } from "./catalog"

const RESULT_ROWS: (keyof CleanupResult)[] = [
    "accounts_removed", "subscriptions_deleted", "users_deleted", "audit_logs_deleted", "notification_logs_deleted",
    "provisioning_tasks_deleted", "user_daily_usage_deleted", "node_stats_deleted", "used_tokens_deleted",
    "conversations_deleted", "admins_reset",
]

const WORD = "ERASE"

/** Erasing customer data takes a backup first. */
export function DangerZone() {
    const { t } = useTranslation("settings")
    const [open, setOpen] = useState(false)
    const [typed, setTyped] = useState("")
    const [running, setRunning] = useState(false)
    const [result, setResult] = useState<CleanupResult | null>(null)
    const backup = useCreateBackup()
    const cleanup = useDatabaseCleanup()

    const erase = async () => {
        setRunning(true)
        try {
            await backup.mutateAsync()
            setResult(await cleanup.mutateAsync())
            setOpen(false)
            setTyped("")
        } catch {
            // both mutations toast their own errors
        } finally {
            setRunning(false)
        }
    }

    return (
        <>
            <DangerCard title={t("danger.title")} note={t("danger.note")}>
                <DangerRow
                    icon={Eraser}
                    tone="danger"
                    title={t("danger.erase.title")}
                    text={t("danger.erase.text")}
                    button={t("danger.erase.button")}
                    onClick={() => setOpen(true)}
                />
            </DangerCard>

            <Dialog open={open} onOpenChange={o => { if (!running) { setOpen(o); if (!o) setTyped("") } }}>
                <DialogContent className="sm:max-w-lg">
                    <DialogHeader>
                        <DialogTitle className="text-red-500">{t("danger.erase.dialogTitle")}</DialogTitle>
                        <DialogDescription>{t("danger.erase.dialogText")}</DialogDescription>
                    </DialogHeader>
                    <div className="grid gap-4 text-sm sm:grid-cols-2">
                        <div>
                            <p className="mb-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">{t("danger.erase.deleted")}</p>
                            <ul className="list-disc space-y-0.5 ps-4 text-muted-foreground">
                                <li>{t("danger.erase.deletedUsers")}</li>
                                <li>{t("danger.erase.deletedSubs")}</li>
                                <li>{t("danger.erase.deletedUsage")}</li>
                                <li>{t("danger.erase.deletedLogs")}</li>
                            </ul>
                        </div>
                        <div>
                            <p className="mb-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">{t("danger.erase.kept")}</p>
                            <ul className="list-disc space-y-0.5 ps-4 text-muted-foreground">
                                <li>{t("danger.erase.keptNodes")}</li>
                                <li>{t("danger.erase.keptSettings")}</li>
                                <li>{t("danger.erase.keptAdmins")}</li>
                            </ul>
                        </div>
                    </div>
                    <div className="space-y-1.5">
                        <Label htmlFor="erase-confirm"><Trans t={t} i18nKey="danger.erase.typeToConfirm" values={{ word: WORD }} components={{ word: <span className="font-mono font-semibold" /> }} /></Label>
                        <Input id="erase-confirm" autoComplete="off" value={typed} onChange={e => setTyped(e.target.value)} placeholder={WORD} className="font-mono" disabled={running} />
                    </div>
                    <DialogFooter>
                        <Button variant="ghost" onClick={() => { setOpen(false); setTyped("") }} disabled={running}>{t("danger.cancel")}</Button>
                        <Button variant="destructive" onClick={erase} disabled={typed !== WORD || running}>
                            {running && <Loader2 className="me-1.5 size-4 animate-spin" />}
                            {running ? (backup.isPending ? t("danger.erase.backingUp") : t("danger.erase.erasing")) : t("danger.erase.confirm")}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            <Dialog open={!!result} onOpenChange={o => { if (!o) setResult(null) }}>
                <DialogContent className="sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>{t("danger.erase.doneTitle")}</DialogTitle>
                        <DialogDescription>{t("danger.erase.doneText")}</DialogDescription>
                    </DialogHeader>
                    {result && (
                        <dl className="divide-y divide-border/50 text-sm">
                            {RESULT_ROWS.filter(k => (result[k] as number) > 0).map(k => (
                                <div key={k} className="flex justify-between py-1.5">
                                    <dt className="text-muted-foreground">{t(`danger.erase.results.${k}`)}</dt>
                                    <dd className="font-mono">{(result[k] as number).toLocaleString(displayLocale())}</dd>
                                </div>
                            ))}
                        </dl>
                    )}
                    <DialogFooter><Button onClick={() => setResult(null)}>{t("danger.erase.done")}</Button></DialogFooter>
                </DialogContent>
            </Dialog>
        </>
    )
}
