import { useTranslation } from "react-i18next"
import { Clock, Plus, QrCode } from "lucide-react"
import { size } from "@/components/dashboard/format"
import { Rows, Swap } from "@/components/motion"
import { Section } from "@/components/router/parts"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { rateText } from "@/lib/net-format"
import { cn } from "@/lib/utils"
import { dayAndTime } from "@/lib/when"
import type { HomeVPNPerson } from "@/lib/types/home-vpn"
import { inSetup, needNewCode } from "./story"
import type { TabData } from "./types"
import { useTurnPerson } from "./use-actions"

const COLUMNS = "md:grid-cols-[minmax(0,1fr)_minmax(0,212px)_76px_124px_44px]"

/** Everybody with a code: who is on, what they used, and their code. */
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
    const now = waiting.length || !codes ? "now" : "code"

    return (
        <Section title={title()} action={add}>
            {count > 0 && (
                <div aria-hidden className={cn("hidden gap-4 border-b border-border py-2 text-sm text-text-secondary md:grid", COLUMNS)}>
                    <span>{t("people.name")}</span>
                    <span>{t(`people.${now}`)}</span>
                    <span className="text-end">{t("people.today")}</span>
                </div>
            )}
            <Rows on={rows.map((p) => p.subscription_id).join()} className="max-md:border-t max-md:border-border-subtle">
                {rows.map((p) => <Person key={p.subscription_id} person={p} data={data} codes={codes} waits={setup && isNew(p)} />)}
            </Rows>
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

function Person({ person, data: { phone, now, open }, codes, waits }: PersonProps) {
    const { t } = useTranslation("homeVpn")
    const { on, busy, turn } = useTurnPerson(person)
    const { name } = person
    const used = size(person.used_today_bytes)
    return (
        <li className={cn("grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 border-border-subtle py-3 not-first:border-t md:gap-x-4", COLUMNS)}>
            <div className="min-w-0">
                <p className="flex min-w-0 items-baseline gap-2">
                    <bdi className="truncate text-base font-medium" title={name}>{name}</bdi>
                    {phone && <span className="shrink-0 text-sm text-text-secondary">{t("people.usedToday", { size: used })}</span>}
                </p>
                {phone && <PersonNow person={person} codes={codes} waits={waits} now={now} />}
            </div>
            {!phone && (
                <>
                    <PersonNow person={person} codes={codes} waits={waits} now={now} />
                    <span className="text-end text-base tabular-nums"><span className="sr-only">{t("people.today")}: </span>{used}</span>
                </>
            )}
            <Button
                variant="outline"
                size={phone ? undefined : "sm"}
                className="max-md:h-11 md:ms-auto md:w-[106px]"
                disabled={waits}
                aria-label={t(person.needs_new_code ? "people.newCodeFor" : "people.codeFor", { name })}
                onClick={() => open({ what: "person", id: person.subscription_id })}
            >
                <QrCode aria-hidden />{t(person.needs_new_code ? "people.newCode" : "people.code")}
            </Button>
            {/* On phones it is in the person's dialog. */}
            {!phone && <Switch aria-label={t("person.can", { name })} checked={on} disabled={busy} onCheckedChange={turn} />}
        </li>
    )
}

function PersonNow({ person: p, codes, waits, now }: { person: HomeVPNPerson; codes: boolean; waits: boolean; now: number }) {
    const { t } = useTranslation("homeVpn")
    const rate = rateText(p.bits_per_second)
    const [state, words] = waits ? ["wait", t("people.waiting")] as const
        : !p.on ? ["off", t("people.switchedOff")] as const
            : codes && p.needs_new_code ? ["wait", t("people.oldCode")] as const
                : p.online ? ["on", t(codes ? "people.withNew" : "people.online")] as const
                    : codes ? ["off", t("people.hasNew")] as const
                        : ["off", p.last_seen ? t("people.lastSeen", { when: dayAndTime(p.last_seen, now) }) : t("people.never")] as const
    return (
        <Swap on={state} className="min-w-0 text-sm leading-5">
            <span className={cn("inline-flex items-center gap-2", state === "on" ? "text-success-text" : state === "wait" ? "text-warning-text" : "text-muted-foreground")}>
                {state === "wait"
                    ? <Clock aria-hidden className="size-3.5 shrink-0" />
                    : <span aria-hidden className={cn("size-2 shrink-0 rounded-full", state === "on" ? "bg-success" : "bg-border-strong")} />}
                <span>
                    <span className={state === "off" ? undefined : "font-medium"}>{words}</span>
                    {state === "on" && !codes && rate && <span className="text-text-secondary tabular-nums">{t("comma")}{rate}</span>}
                </span>
            </span>
        </Swap>
    )
}
