import { useState, type ReactNode } from "react"
import { Link, useNavigate } from "react-router"
import { ArrowUpRight, CloudDownload, Loader2, RefreshCw, RotateCcw, Upload } from "lucide-react"
import { useTranslation } from "react-i18next"
import type { TFunction } from "i18next"
import { Button } from "@/components/ui/button"
import { useConfirm } from "@/components/ui/confirm-dialog"
import { SettingRow, SettingsGroup, StateBadge } from "@/components/settings-page/settings-group"
import type { NodeXray, UpdateStatus } from "@/lib/api/updates"
import { useCancelSchedule, useCheckUpdates, useRollback, useUpdates } from "@/lib/queries/use-updates"
import { dateTime, isPrerelease, mb, panelLine, plainNotes, routeLabel, took, weekdayTime } from "@/lib/updates-state"
import { useNodesStore } from "@/store/nodes-store"
import { day, since, type CardDef, type StatusLine } from "./catalog"
import { CopyValue, StatusRow } from "./settings-card"
import { UpdateDialog, UpdateProgressDialog, UploadDialog } from "./update-dialogs"

const RELEASES = "https://github.com/nasnet-community/nasnet-panel-linux/releases"

function Version({ v }: { v: string }) {
    const { t } = useTranslation("settings")
    return (
        <span className="inline-flex items-center gap-2">
            <span dir="ltr" className="font-mono text-[13px]">{v}</span>
            {isPrerelease(v) && <StateBadge tone="muted">{t("updates.beta")}</StateBadge>}
        </span>
    )
}

function Loading({ card }: { card: CardDef }) {
    const { isError } = useUpdates()
    const { t } = useTranslation("settings")
    return (
        <SettingsGroup id={card.id} icon={card.icon} title={card.title} description={card.description}>
            <SettingRow label={t("card.status")}>
                <span className="text-muted-foreground">{isError ? t("updates.loadFailed") : t("updates.loading")}</span>
            </SettingRow>
        </SettingsGroup>
    )
}

/** The rows that differ by install kind: a command to run instead of a button. */
function commandRow(st: UpdateStatus, t: TFunction<"settings">) {
    const k = st.kind
    if (k.name === "systemd" || !k.command) return null
    const label = k.name === "docker" ? t("updates.cmd.docker") : k.name === "not_root" ? t("updates.cmd.notRoot") : t("updates.cmd.cli")
    const hint = k.name === "docker" ? t("updates.cmd.dockerHint")
        : k.name === "not_root" ? t("updates.cmd.notRootHint")
            : t("updates.cmd.cliHint")
    return (
        <SettingRow label={label} hint={hint} action={<CopyValue text={k.command} />}>
            <span dir="ltr" className="font-mono text-[13px] [overflow-wrap:anywhere]">{k.command}</span>
        </SettingRow>
    )
}

export function UpdatePanelCard({ card }: { card: CardDef }) {
    const { data: st } = useUpdates()
    const { t } = useTranslation("settings")
    const check = useCheckUpdates()
    const rollback = useRollback()
    const cancel = useCancelSchedule()
    const confirm = useConfirm()
    const [dialog, setDialog] = useState<"update" | "upload" | null>(null)
    const [jobId, setJobId] = useState<string | null>(null)

    if (!st) return <Loading card={card} />
    const line = panelLine(st)
    const job = st.job && st.job.phase !== "done" ? st.job : undefined
    const offer = st.available
    const systemd = st.kind.name === "systemd"
    const status: StatusLine = { tone: line.tone, text: line.text, hint: line.hint }
    const step = job?.steps.find(s => s.status === "running")
    const follow = (id: string) => setJobId(id)

    const runRollback = async () => {
        if (!st.rollback) return
        if (!await confirm({
            title: t("updates.rollbackTitle", { version: st.rollback.version }),
            description: t("updates.rollbackText", { version: st.rollback.version, current: st.current }),
            confirmLabel: t("updates.rollbackConfirm"),
            variant: "warning",
        })) return
        rollback.mutate(undefined, { onSuccess: follow })
    }
    const runCancel = async () => {
        if (!st.schedule) return
        if (!await confirm({
            title: t("updates.cancelTitle"),
            description: t("updates.cancelText", { version: st.schedule.version, at: weekdayTime(st.schedule.at) }),
            confirmLabel: t("updates.cancelConfirm"),
            cancelLabel: t("updates.keepIt"),
        })) return
        cancel.mutate()
    }

    const notice = st.net_pending && systemd && offer
        ? <span className="flex flex-wrap items-center gap-x-2 gap-y-1">{t("updates.netPending")}
            <Link to="/router" className="inline-flex items-center gap-1 text-xs font-medium text-foreground hover:underline hover:underline-offset-4">{t("updates.openRouter")}<ArrowUpRight className="size-3 rtl:-scale-x-100" aria-hidden /></Link></span>
        : st.kind.name === "not_root"
            ? t("updates.notRoot")
            : undefined

    const lastCheck = st.check
    const checkHint = lastCheck?.error ? t("updates.checkFailed", { error: lastCheck.error }) : lastCheck ? t("updates.through", { route: routeLabel(lastCheck.route, st.mirror_url) }) : undefined

    return (
        <>
            <SettingsGroup
                id={card.id} icon={card.icon} title={card.title}
                description={st.check_enabled ? card.description : t("updates.checksOff")}
                tone={line.tone === "off" ? undefined : line.tone}
                notice={notice}
            >
                <StatusRow line={status} />
                {job && (
                    <SettingRow
                        label={t("updates.progress")}
                        hint={job.route ? t("updates.through", { route: routeLabel(job.route, st.mirror_url) }) : undefined}
                        action={<Button type="button" variant="outline" size="sm" className="h-8" onClick={() => follow(job.id)}>{t("updates.showProgress")}</Button>}
                    >
                        <span className="inline-flex items-center gap-2">
                            <Loader2 className="size-3.5 animate-spin text-blue-500" aria-hidden />
                            {step ? `${step.label}${step.detail ? ` · ${step.detail}` : ""}` : t("updates.working")}
                        </span>
                    </SettingRow>
                )}
                <SettingRow label={t("updates.running")} hint={st.kind.name === "docker" ? t("updates.inDocker") : st.built_at ? t("updates.built", { date: day(st.built_at) }) : undefined}>
                    <Version v={st.current} />
                </SettingRow>
                {st.rollback && !job && (
                    <SettingRow
                        label={t("updates.previous")}
                        hint={t("updates.previousHint", { date: day(st.rollback.until) })}
                        action={<Button type="button" variant="outline" size="sm" className="h-8 gap-1.5" onClick={runRollback} disabled={rollback.isPending}><RotateCcw className="size-3.5" />{t("updates.rollback")}</Button>}
                    >
                        <Version v={st.rollback.version} />
                    </SettingRow>
                )}
                {offer && !job && (
                    <SettingRow
                        label={t("updates.available")}
                        hint={`${t("updates.released", { date: day(offer.built_at) })}${systemd ? ` · ${t("updates.toDownload", { size: mb(offer.size) })}` : ""}`}
                        action={systemd && (
                            <Button
                                type="button" size="sm" variant={line.state === "failed" ? "outline" : "default"} className="h-8 gap-1.5"
                                onClick={() => setDialog("update")} disabled={!!st.net_pending}
                            >
                                <CloudDownload className="size-3.5" />{line.state === "failed" ? t("updates.tryAgain") : st.schedule ? t("updates.updateNow") : t("updates.update")}
                            </Button>
                        )}
                    >
                        <span className="font-semibold"><Version v={offer.version} /></span>
                    </SettingRow>
                )}
                {st.schedule && !job && (
                    <SettingRow
                        label={t("updates.scheduled")}
                        hint={t("updates.scheduledHint")}
                        action={<Button type="button" variant="outline" size="sm" className="h-8" onClick={runCancel} disabled={cancel.isPending}>{t("updates.cancel")}</Button>}
                    >
                        {weekdayTime(st.schedule.at)}
                    </SettingRow>
                )}
                {commandRow(st, t)}
                <SettingRow
                    label={t("updates.lastCheck")}
                    hint={checkHint}
                    action={
                        <Button type="button" variant="outline" size="sm" className="h-8 gap-1.5" onClick={() => check.mutate()} disabled={check.isPending || !!job}>
                            {check.isPending ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}{t("updates.checkNow")}
                        </Button>
                    }
                >
                    {lastCheck ? t("updates.ago", { duration: since(lastCheck.checked_at) }) : <span className="text-muted-foreground">{t("updates.never")}</span>}
                </SettingRow>
                {systemd && !job && (
                    <SettingRow
                        label={t("updates.offline")}
                        hint={t("updates.offlineHint")}
                        action={<Button type="button" variant="outline" size="sm" className="h-8 gap-1.5" onClick={() => setDialog("upload")}><Upload className="size-3.5" />{t("updates.upload")}</Button>}
                    >
                        {t("updates.uploadFile")}
                    </SettingRow>
                )}
            </SettingsGroup>
            {offer && (
                <UpdateDialog open={dialog === "update"} onOpenChange={o => setDialog(o ? "update" : null)} status={st} offer={offer} onStarted={follow} />
            )}
            <UploadDialog open={dialog === "upload"} onOpenChange={o => setDialog(o ? "upload" : null)} status={st} arch={st.arch} onStarted={follow} />
            <UpdateProgressDialog open={!!jobId} onOpenChange={o => { if (!o) setJobId(null) }} jobId={jobId} />
        </>
    )
}

/** The notes of the release on offer, folded to their lines. */
export function UpdateNotesCard({ card }: { card: CardDef }) {
    const { data: st } = useUpdates()
    const { t } = useTranslation("settings")
    const offer = st?.available ?? (st?.check?.blocked ? st.check.latest : undefined)
    if (!offer) return null
    const lines = plainNotes(offer.notes)
    return (
        <SettingsGroup
            id={card.id} icon={card.icon} title={t("updates.whatsNew", { version: offer.version })} description={card.description}
            action={
                <Button asChild variant="ghost" size="sm" className="h-8 gap-1 px-2 text-muted-foreground hover:text-foreground">
                    <a href={`${RELEASES}/tag/${offer.version}`} target="_blank" rel="noreferrer">{t("updates.onGithub")}<ArrowUpRight className="size-3.5 rtl:-scale-x-100" aria-hidden /></a>
                </Button>
            }
        >
            {lines.length
                ? <ul dir="ltr" className="list-disc space-y-1 py-3 pl-9 pr-4 text-sm">{lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
                : <p className="px-4 py-3 text-sm text-muted-foreground">{t("updates.noNotes")}</p>}
        </SettingsGroup>
    )
}

function names(xs: NodeXray[], t: TFunction<"settings">) {
    const n = xs.map(x => (x.local ? t("updates.parts.builtIn") : x.name))
    return n.length <= 2 ? n.join(t("updates.parts.and")) : t("updates.parts.andMore", { names: n.slice(0, 2).join(t("catalog.listSep")), count: n.length - 2 })
}

/** What updates elsewhere. Every row is a link; nothing updates from here. */
export function UpdatePartsCard({ card }: { card: CardDef }) {
    const { data: st } = useUpdates()
    const { t } = useTranslation("settings")
    const navigate = useNavigate()
    const setSelected = useNodesStore(s => s.setSelected)
    if (!st) return null
    const { agents, xray, geofiles } = st.parts
    const open = (ids: number[]) => {
        setSelected(ids)
        navigate("/nodes")
    }
    const openLink = (ids: number[]) => (
        <button type="button" onClick={() => open(ids)} className="inline-flex items-center gap-1 text-xs font-medium text-foreground hover:underline hover:underline-offset-4">
            {t("updates.parts.openNodes")}<ArrowUpRight className="size-3 rtl:-scale-x-100" aria-hidden />
        </button>
    )

    let agentLine: StatusLine = { tone: "off", text: t("updates.parts.noRemote") }
    if (agents && agents.total > 0) {
        agentLine = agents.due.length
            ? { tone: "warn", text: t("updates.parts.agentsDue", { count: agents.due.length, total: agents.total }), hint: t("updates.parts.agentsDueHint") }
            : { tone: "ok", text: agents.total === 1 ? t("updates.parts.oneCurrent") : t("updates.parts.allCurrent", { count: agents.total }), hint: t("updates.parts.agentsHint") }
    }

    let xrayLine: StatusLine = { tone: "off", text: t("updates.parts.noXray"), hint: t("updates.parts.tested", { version: st.tested_xray }) }
    if (xray && (xray.current || xray.older.length || xray.newer.length)) {
        const newer = xray.newer.length
            ? ` ${xray.newer.length === 1
                ? t("updates.parts.newerOne", { names: names(xray.newer, t), version: xray.newer[0].version })
                : t("updates.parts.newerMany", { names: names(xray.newer, t) })}`
            : ""
        if (xray.older.length) {
            xrayLine = { tone: "warn", text: t("updates.parts.older", { count: xray.older.length }), hint: `${t("updates.parts.tested", { version: xray.tested })}${newer}` }
        } else if (xray.newer.length) {
            const who = xray.newer.length === 1 ? (xray.newer[0].local ? t("updates.parts.builtInRuns") : t("updates.parts.nameRuns", { name: xray.newer[0].name })) : t("updates.parts.nodesRun", { count: xray.newer.length })
            xrayLine = { tone: "warn", text: t("updates.parts.newer", { who }), hint: `${newer.trim()} ${t("updates.parts.testedWith", { version: xray.tested })}` }
        } else {
            xrayLine = { tone: "ok", text: t("updates.parts.allTested", { version: xray.tested }) }
        }
    }

    return (
        <SettingsGroup id={card.id} icon={card.icon} title={card.title} description={card.description}>
            <PartRow label={t("updates.parts.agents")} line={agentLine} action={agents?.due.length ? openLink(agents.due) : undefined} />
            <PartRow label="Xray" line={xrayLine} action={xray?.older.length ? openLink(xray.older.map(x => x.id)) : undefined} />
            <PartRow
                label={t("updates.parts.geofiles")}
                line={{ tone: "ok", text: geofiles.built_at ? t("updates.parts.builtInFrom", { date: day(geofiles.built_at) }) : t("updates.parts.builtInShort"), hint: t("updates.parts.geofilesHint") }}
            />
        </SettingsGroup>
    )
}

function PartRow({ label, line, action }: { label: string; line: StatusLine; action?: ReactNode }) {
    const dot = { ok: "bg-emerald-500", warn: "bg-amber-500", danger: "bg-red-500", off: "bg-muted-foreground/60" }[line.tone]
    return (
        <SettingRow label={label} hint={line.hint} action={action}>
            <span className="inline-flex min-w-0 items-start gap-2">
                <span className={`mt-[7px] size-1.5 shrink-0 rounded-full ${dot}`} aria-hidden />
                <span className="[overflow-wrap:anywhere]">{line.text}</span>
            </span>
        </SettingRow>
    )
}

const RESULT = {
    ok: { tone: "ok", update: "updated", rollback: "rolledBack" },
    rolled_back: { tone: "danger", update: "rolledBack", rollback: "rolledBack" },
    failed: { tone: "danger", update: "failed", rollback: "failed" },
} as const

export function UpdateHistoryCard({ card }: { card: CardDef }) {
    const { data: st } = useUpdates()
    const { t } = useTranslation("settings")
    if (!st) return null
    return (
        <SettingsGroup id={card.id} icon={card.icon} title={card.title} description={card.description}>
            {st.history.length === 0 && (
                <SettingRow label="">
                    <span className="text-muted-foreground">{t("updates.history.none")}</span>
                </SettingRow>
            )}
            {st.history.map(h => {
                const r = RESULT[h.result] ?? RESULT.failed
                return (
                    <SettingRow
                        key={h.id}
                        label={dateTime(h.finished_at)}
                        hint={h.result === "ok" ? t("updates.history.took", { took: took(h) }) : h.reason}
                        action={<StateBadge tone={r.tone}>{t(`updates.history.${r[h.kind]}`)}</StateBadge>}
                    >
                        <span dir="ltr" className="font-mono text-[13px]">{h.from} → {h.to}</span>
                    </SettingRow>
                )
            })}
        </SettingsGroup>
    )
}
