import { useEffect, useState, type ReactNode } from "react"
import { Link, useLocation } from "react-router"
import { useTranslation } from "react-i18next"
import { Archive, Lock, Send, Smartphone, type LucideIcon } from "lucide-react"
import { AlertRulesCard } from "@/components/alerts/alert-rules-card"
import { useModeSwitch } from "@/components/mode/mode-switch"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { getApiBaseUrl } from "@/lib/config"
import { useAlertRules } from "@/lib/queries/use-alerts"
import { useCheckUpdates, useUpdates } from "@/lib/queries/use-updates"
import { panelLine } from "@/lib/updates-state"
import { formatBytes } from "@/lib/utils"
import { EASY_CARDS, cardById, hiddenSettings, on, when, type Ctx, type EasyRow } from "./catalog"
import { CardView } from "./card-view"
import { ChangePasswordDialog } from "./password-card"
import { PlainRow, RowButton } from "./plain-row"
import { usePage } from "./settings-card"
import { SetupRow } from "./setup-row"
import { useVPNServerSetting } from "./use-vpn-server-setting"
import { VPNServerRow } from "./vpn-server-row"

/** Settings in Easy: today's cards as one list, each behind its button. */
export function EasySettings() {
    const { t } = useTranslation("settings")
    const { ctx, report, setDraft } = usePage()
    const { role, busy, choose } = useModeSwitch()
    const { hash } = useLocation()
    const [open, setOpen] = useState<EasyRow | null>(null)
    const hidden = hiddenSettings(role, ctx.values)
    const vpnServer = useVPNServerSetting(role === "router")

    // /settings#bot from the search opens that row.
    useEffect(() => {
        const row = EASY_CARDS[hash.slice(1)]
        if (row) setOpen(row)
    }, [hash])

    const cards = Object.keys(EASY_CARDS).filter((id) => EASY_CARDS[id] === open)
    const close = () => {
        setOpen(null)
        for (const id of cards) {
            setDraft(id, () => undefined)
            report(id, false)
        }
    }

    return (
        <div className="space-y-6">
            <div className="divide-y divide-border rounded-2xl border border-border bg-card shadow-sm">
                <Group icon={Lock} title={t("easy.groups.signIn")}>
                    <AddressRow ctx={ctx} router={role === "router"} onChange={() => setOpen("address")} />
                    <PlainRow
                        title={t("easy.password.title")}
                        value={t("easy.signedInAs", { name: ctx.status?.admin.username ?? "admin" })}
                        detail={t("easy.password.detail")}
                        action={<RowButton onClick={() => setOpen("password")}>{t("easy.change")}</RowButton>}
                    />
                </Group>
                <Group icon={Send} title={t("easy.groups.messages")}>
                    <BotRow ctx={ctx} onChange={() => setOpen("bot")} />
                    <AlertsRow ctx={ctx} onChoose={() => setOpen("alerts")} />
                </Group>
                {vpnServer && <Group icon={Smartphone} title={t("easy.groups.away")}><VPNServerRow /></Group>}
                <Group icon={Archive} title={t("easy.groups.upkeep")}>
                    <BackupRow ctx={ctx} />
                    <UpdatesRow ctx={ctx} onOpen={() => setOpen("updates")} />
                    <SetupRow />
                </Group>
            </div>

            <p className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-sm text-text-secondary">
                {t("easy.hidden", { count: hidden })}
                <button
                    type="button"
                    disabled={busy}
                    onClick={() => void choose("advanced")}
                    className="relative tap cursor-pointer rounded-sm font-medium text-foreground underline decoration-border-strong underline-offset-4 hover:decoration-foreground max-md:min-h-11"
                >
                    {t("easy.switch")}
                </button>
            </p>

            <ChangePasswordDialog open={open === "password"} onOpenChange={(next) => !next && close()} username={ctx.status?.admin.username} />
            <Dialog open={open !== null && open !== "password"} onOpenChange={(next) => !next && close()}>
                <DialogContent className="max-w-[720px] overflow-y-auto">
                    <DialogHeader className="pe-8 text-start">
                        <DialogTitle>{open && t(`easy.${open}.title`)}</DialogTitle>
                    </DialogHeader>
                    <div className="@container space-y-4">
                        {open === "alerts" ? <AlertRulesCard /> : cards.map((id) => <CardView key={id} card={cardById(id)!} />)}
                    </div>
                </DialogContent>
            </Dialog>
        </div>
    )
}

function Group({ icon: Icon, title, children }: { icon: LucideIcon; title: string; children: ReactNode }) {
    return (
        <section className="grid gap-x-6 px-4 py-2 sm:px-6 lg:grid-cols-[212px_minmax(0,1fr)]">
            <h2 className="flex items-center gap-2.5 self-start pt-4 text-base font-semibold leading-5 max-lg:pb-1">
                <Icon className="size-4.5 text-muted-foreground" aria-hidden />
                {title}
            </h2>
            <div className="@container">{children}</div>
        </section>
    )
}

const HTTPS_TEXT = { "self-signed": "selfSigned", acme: "acme", files: "files", plain: "plain" } as const

function AddressRow({ ctx, router, onChange }: { ctx: Ctx; router: boolean; onChange: () => void }) {
    const { t } = useTranslation("settings")
    // A router's setup moves the panel to the home network, and the saved address is from before it.
    const base = ((!router && ctx.values.app_base_url) || window.location.origin).replace(/\/$/, "")
    const https = ctx.status?.https.mode
    return (
        <PlainRow
            title={t("easy.address.title")}
            value={<span dir="ltr" className="font-mono text-[13px]">{base}{ctx.values.panel_base_path ?? getApiBaseUrl()}</span>}
            detail={https && (
                <span className={https === "plain" ? "text-warning-text" : undefined}>{t(`easy.address.${HTTPS_TEXT[https]}`)}</span>
            )}
            action={<RowButton onClick={onChange}>{t("easy.change")}</RowButton>}
        />
    )
}

function BotRow({ ctx, onChange }: { ctx: Ctx; onChange: () => void }) {
    const { t } = useTranslation("settings")
    const bot = ctx.status?.bot
    const muted = bot?.state === "running" && !on(ctx.values.telegram_bot_enabled)
    const value = !bot || bot.state === "disabled" ? t("easy.bot.off")
        : muted ? t("easy.bot.muted")
        : bot.state === "running" ? t("easy.bot.running", { name: `@${bot.username}` })
        : t(`easy.bot.${bot.state}`)
    return (
        <PlainRow
            title={t("easy.bot.title")}
            value={<span className={bot?.state === "rejected" ? "text-destructive-text" : undefined}>{value}</span>}
            detail={bot?.state === "running" ? t("easy.bot.runningDetail") : t("easy.bot.offDetail")}
            action={<RowButton onClick={onChange}>{t("easy.change")}</RowButton>}
        />
    )
}

function AlertsRow({ ctx, onChoose }: { ctx: Ctx; onChoose: () => void }) {
    const { t } = useTranslation("settings")
    const { data: rules, isError } = useAlertRules()
    // Fired rules reach Telegram as this one event.
    const sent = ctx.status?.bot.state === "running" && on(ctx.values.notification_telegram_system_alert)
    return (
        <PlainRow
            title={t("easy.alerts.title")}
            value={rules
                ? t("easy.alerts.count", { on: rules.filter((r) => r.enabled).length, count: rules.length })
                : isError ? t("easy.alerts.unknown") : <span aria-hidden>…</span>}
            detail={sent ? t("easy.alerts.telegram") : t("easy.alerts.bell")}
            action={<RowButton onClick={onChoose}>{t("easy.choose")}</RowButton>}
        />
    )
}

function BackupRow({ ctx }: { ctx: Ctx }) {
    const { t } = useTranslation("settings")
    const hours = Number(ctx.values.backup_interval_hours) || 24
    const result = ctx.status?.backup.result
    const last = result?.ok && result.sent && result.size_bytes
        ? { tone: "ok" as const, text: t("easy.backup.sent", { at: when(result.at), size: formatBytes(result.size_bytes) }) }
        : cardById("backups")?.status?.(ctx)
    return (
        <PlainRow
            title={t("easy.backup.title")}
            value={!on(ctx.values.backup_enabled) ? t("easy.backup.off") : hours === 24 ? t("easy.backup.daily") : t("easy.backup.hours", { count: hours })}
            detail={last
                ? <span className={last.tone === "danger" ? "text-destructive-text" : last.tone === "warn" ? "text-warning-text" : undefined}>{last.text}</span>
                : t("easy.backup.none")}
            action={<RowButton asChild><Link to="/backup">{t("easy.open")}</Link></RowButton>}
        />
    )
}

function UpdatesRow({ ctx, onOpen }: { ctx: Ctx; onOpen: () => void }) {
    const { t } = useTranslation("settings")
    const { data: updates } = useUpdates()
    const check = useCheckUpdates()
    const line = updates && panelLine(updates)
    const newest = line?.state === "up_to_date" || line?.state === "updated"
    // Anything to act on opens the card; otherwise there is only looking.
    const waiting = line && ["running", "scheduled", "failed", "available", "blocked"].includes(line.state)
    return (
        <PlainRow
            title={t("easy.updates.title")}
            value={!updates || !line ? <span dir="ltr">{ctx.status?.hub.version}</span>
                : newest ? t("easy.updates.newest", { version: updates.current })
                : line.text}
            detail={waiting ? line.hint : updates?.check ? t("easy.updates.checked", { at: when(updates.check.checked_at) }) : t("easy.updates.never")}
            action={waiting
                ? <RowButton onClick={onOpen}>{t("easy.open")}</RowButton>
                : <RowButton onClick={() => check.mutate()} loading={check.isPending}>{t("easy.updates.check")}</RowButton>}
        />
    )
}
