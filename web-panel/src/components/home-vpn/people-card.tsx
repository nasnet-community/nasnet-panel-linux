import { useTranslation } from "react-i18next"
import { Clock, Pencil, Plus, QrCode } from "lucide-react"
import { limit as sizeOfLimit, size } from "@/components/dashboard/format"
import { Rows, Swap } from "@/components/motion"
import { Section } from "@/components/router/parts"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { dayOf, daysBetween, dayText } from "@/lib/calendar"
import { rateText } from "@/lib/net-format"
import { cn } from "@/lib/utils"
import { dayAndTime } from "@/lib/when"
import type { HomeVPNPerson } from "@/lib/types/home-vpn"
import { Meter } from "./limit-parts"
import { usedPercent, usedTone } from "./limits"
import { inSetup, needNewCode } from "./story"
import type { TabData } from "./types"
import { useTurnPerson } from "./use-actions"

const COLUMNS = "grid grid-cols-[minmax(0,1fr)_138px_92px_var(--buttons)] gap-x-3.5 @min-[780px]:grid-cols-[minmax(0,1fr)_84px_156px_104px_var(--buttons)] @min-[780px]:gap-x-5"
/** In a narrow list it stands next to the name instead. */
const WIDE = "hidden @min-[780px]:block"

/** Everybody with a code: who is on, what they used and may use, and their code. */
export function PeopleCard({ data }: { data: TabData }) {
    const { t } = useTranslation("homeVpn")
    const { kind, view, phone, open } = data
    const { people } = view
    const setup = inSetup(view)
    // It is about the codes now, so those who still wait for one come first.
    const codes = kind === "address_changed" && !view.own_domain || kind === "new_codes"
    const rows = codes ? [...people].sort((a, b) => Number(b.needs_new_code) - Number(a.needs_new_code)) : people
    const count = people.length
    const waiting = setup ? people.filter(isNew) : []

    const title = () => {
        if (!count) return t("people.none")
        if (waiting.length) return t("people.added", { count })
        if (codes) return needNewCode(view) === count ? t("people.nobodyNew") : t("people.haveNew", { count: count - needNewCode(view), all: count })
        if (kind === "switched_off") return t("people.off", { count })
        return view.connected ? t("people.connected", { count, connected: view.connected }) : t("people.nobody")
    }
    const add = (
        <div className="flex items-center gap-4 max-md:w-full max-md:flex-wrap max-md:gap-2">
            {setup && <span className="text-sm text-text-secondary">{t("people.afterSetup")}</span>}
            <Button
                size={phone ? undefined : "sm"}
                variant={kind === "working" ? "default" : "outline"}
                className="max-md:h-11 max-md:w-full"
                disabled={setup}
                onClick={() => open({ what: "add" })}
            >
                <Plus aria-hidden />{t("people.add")}
            </Button>
        </div>
    )

    return (
        <Section title={title()} action={add}>
            <div className={cn("@container", codes ? "[--buttons:208px]" : "[--buttons:128px]")}>
                {count > 0 && !phone && (
                    <div aria-hidden className={cn("border-b border-border py-2 text-sm text-text-secondary", COLUMNS)}>
                        <span>{t("people.name")}</span>
                        <span className={WIDE}>{t("people.today")}</span>
                        <span>{t("people.traffic")}</span>
                        <span>{t("people.days")}</span>
                    </div>
                )}
                <Rows on={rows.map((p) => p.subscription_id).join()} className="max-md:border-t max-md:border-border-subtle">
                    {rows.map((p) => <Person key={p.subscription_id} person={p} data={data} codes={codes} waits={setup && isNew(p)} />)}
                </Rows>
            </div>
            {!count && <p className="py-2 text-sm text-text-secondary">{t(setup ? "people.firstComes" : "people.noneSub")}</p>}
            {waiting.length === 1 && <p className="pt-3 text-sm text-text-secondary">{t("people.codeComes", { name: waiting[0].name })}</p>}
        </Section>
    )
}

/** Nobody has used this code, so there is none yet while it is set up. */
const isNew = (p: HomeVPNPerson) => !p.online && !p.last_seen

interface PersonProps {
    person: HomeVPNPerson
    data: TabData
    codes: boolean
    waits: boolean
}

function Person({ person: p, data: { phone, now, open }, codes, waits }: PersonProps) {
    const { t } = useTranslation("homeVpn")
    const { on, busy, turn } = useTurnPerson(p)
    const { name, subscription_id: id } = p
    const used = size(p.used_today_bytes)
    const who = (
        <div className="min-w-0">
            <p className="flex min-w-0 items-baseline gap-2">
                <bdi className="truncate text-base font-medium" title={name}>{name}</bdi>
                <span className="shrink-0 text-sm text-text-secondary tabular-nums @min-[780px]:hidden">{t("people.usedToday", { size: used })}</span>
            </p>
            <PersonNow person={p} codes={codes} waits={waits} now={now} />
        </div>
    )
    const codeFor = t(p.needs_new_code ? "people.newCodeFor" : "people.codeFor", { name })
    // Words where nothing can hover, and where the new code is what there is to do.
    const inWords = phone || (codes && p.needs_new_code)
    const code = (
        <Button
            variant={inWords ? "outline" : "ghost"}
            size={phone ? undefined : inWords ? "sm" : "icon"}
            className={phone ? "h-11 flex-1" : inWords ? "w-[106px]" : "size-8"}
            disabled={waits}
            aria-label={codeFor}
            title={inWords ? undefined : codeFor}
            onClick={() => open({ what: "person", id })}
        >
            <QrCode aria-hidden />{inWords && t(p.needs_new_code ? "people.newCode" : "people.code")}
        </Button>
    )
    const toggle = (
        <Switch
            aria-label={t("person.can", { name })}
            checked={on}
            disabled={busy}
            // Nobody gets in past a limit that is reached: that comes first.
            onCheckedChange={(next) => { if (next && p.stopped) open({ what: "edit", id, turnOn: true }); else turn(next) }}
        />
    )
    const edit = { "aria-label": t("edit.title", { name }), onClick: () => open({ what: "edit", id }) }

    if (phone) return (
        <li className="flex flex-col gap-3 border-border-subtle py-4 not-first:border-t">
            <div className="flex items-center justify-between gap-3">{who}{toggle}</div>
            <LimitsBox person={p} now={now} />
            <div className="flex gap-2">
                {code}
                <Button variant="outline" className="h-11 flex-1" {...edit}><Pencil aria-hidden />{t("people.edit")}</Button>
            </div>
        </li>
    )
    return (
        <li className={cn("items-center border-border-subtle py-3 not-first:border-t", COLUMNS)}>
            {who}
            <span className={cn("text-sm tabular-nums", WIDE)}><span className="sr-only">{t("people.today")}: </span>{used}</span>
            <LimitCell person={p} />
            <DaysCell person={p} now={now} />
            <div className="flex items-center justify-end gap-2">
                {code}
                <Button variant="ghost" size="icon" className="size-8" title={edit["aria-label"]} {...edit}><Pencil aria-hidden /></Button>
                <span className="ms-1 flex">{toggle}</span>
            </div>
        </li>
    )
}

const DOTS = { on: "bg-success", stopped: "bg-warning", off: "bg-border-strong" }
const WORDS = { on: "text-success-text", stopped: "text-warning-text", wait: "text-warning-text", off: "text-muted-foreground" }

function PersonNow({ person: p, codes, waits, now }: { person: HomeVPNPerson; codes: boolean; waits: boolean; now: number }) {
    const { t } = useTranslation("homeVpn")
    const rate = rateText(p.bits_per_second)
    const [state, words] = waits ? ["wait", t("people.waiting")] as const
        : !p.on ? ["off", t("people.switchedOff")] as const
            : p.stopped ? ["stopped", t(p.stopped === "limit" ? "people.limitReached" : "people.ended")] as const
                : codes && p.needs_new_code ? ["wait", t("people.oldCode")] as const
                    : p.online ? ["on", t(codes ? "people.withNew" : "people.online")] as const
                        : codes ? ["off", t("people.hasNew")] as const
                            : ["off", p.last_seen ? t("people.lastSeen", { when: dayAndTime(p.last_seen, now) }) : t("people.never")] as const
    return (
        <Swap on={state} className="min-w-0 text-sm leading-5">
            <span className={cn("inline-flex items-center gap-2", WORDS[state])}>
                {state === "wait"
                    ? <Clock aria-hidden className="size-3.5 shrink-0" />
                    : <span aria-hidden className={cn("size-2 shrink-0 rounded-full", DOTS[state])} />}
                <span>
                    <span className={state === "off" ? undefined : "font-medium"}>{words}</span>
                    {state === "on" && !codes && rate && <span className="text-text-secondary tabular-nums">{t("comma")}{rate}</span>}
                </span>
            </span>
        </Swap>
    )
}

function LimitMeter({ person: p }: { person: HomeVPNPerson }) {
    const { t } = useTranslation("homeVpn")
    const percent = usedPercent(p.used_bytes, p.limit_bytes)
    return <Meter percent={percent} tone={usedTone(percent)} label={t("limit.traffic")} />
}

function LimitCell({ person: p }: { person: HomeVPNPerson }) {
    const { t } = useTranslation("homeVpn")
    if (!p.limit_bytes) return <span className="text-sm text-muted-foreground">{t("limit.none")}</span>
    return (
        <div className="flex min-w-0 flex-col gap-1.5">
            <span className="text-sm whitespace-nowrap tabular-nums">{t("people.usedOf", { used: size(p.used_bytes), limit: sizeOfLimit(p.limit_bytes) })}</span>
            <LimitMeter person={p} />
        </div>
    )
}

/** Days to the last one, and how much of a hurry that is. */
function daysOf(p: HomeVPNPerson, now: number) {
    if (!p.ends_at) return null
    const left = daysBetween(dayOf(now), dayOf(p.ends_at))
    const ended = Date.parse(p.ends_at) <= now
    return { left, ended, today: !ended && left <= 0, tone: ended ? "text-destructive-text" : left <= 7 ? "text-warning-text" : undefined }
}

function DaysCell({ person: p, now }: { person: HomeVPNPerson; now: number }) {
    const { t } = useTranslation("homeVpn")
    const days = daysOf(p, now)
    if (!days) return <span className="text-sm text-muted-foreground">{t("limit.noEnd")}</span>
    return (
        <div className="flex min-w-0 flex-col whitespace-nowrap tabular-nums">
            <span className={cn("text-sm leading-5", days.tone)}>{days.ended ? t("limit.ended") : days.today ? t("limit.endsToday") : t("limit.days", { count: days.left })}</span>
            <span className="text-xs text-muted-foreground">{dayText(p.ends_at!, "short")}</span>
        </div>
    )
}

/** Both on a phone, and nothing for somebody without either. */
function LimitsBox({ person: p, now }: { person: HomeVPNPerson; now: number }) {
    const { t } = useTranslation("homeVpn")
    const days = daysOf(p, now)
    if (!p.limit_bytes && !days) return null
    return (
        <div className="flex flex-col gap-1.5 rounded-md border border-border px-3 py-2">
            <p className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm tabular-nums">
                <span>{p.limit_bytes ? t("people.usedOf", { used: size(p.used_bytes), limit: sizeOfLimit(p.limit_bytes) }) : t("limit.none")}</span>
                {days && <span className={days.tone ?? "text-text-secondary"}>{days.ended ? t("limit.ended") : days.today ? t("limit.endsToday") : t("limit.daysLeft", { count: days.left })}</span>}
            </p>
            {p.limit_bytes > 0 && <LimitMeter person={p} />}
        </div>
    )
}
