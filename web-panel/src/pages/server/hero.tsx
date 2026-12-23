import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Play, RotateCw, Send, Users } from "lucide-react"
import { Button, Skeleton } from "@nasnet-community/ui"
import { ServerDrawing, type MachinePerson } from "@/components/machine"
import { Late, Swap } from "@/components/motion"
import { useConfirm } from "@/components/ui/confirm-dialog"
import { intlLocale } from "@/i18n/format"
import { useServerAddress, useServerOverview, useSNIs } from "@/lib/queries"
import type { Node } from "@/lib/types"
import type { ServerAddress, ServerOverview } from "@/lib/types/setup"
import { AddressDialog } from "@/pages/setup/server/address-dialog"
import { Fact, Facts, Mono, TextButton } from "@/pages/setup/server/parts"
import { size } from "@/pages/setup/server/size"
import { certificateFor } from "./connections"
import { useRestart, useSaveAddress } from "./use-server"

/** What hangs on the server in the drawing. */
export interface OpenWay {
    id: string
    name: string
    /** null while it can't be counted. */
    online: number | null
    telegram?: boolean
}

const MAX_DRAWN = 4

type State = "working" | "busy" | "problem" | "stopped" | "silent"

function stateOf(node: Node, overview: ServerOverview | undefined): State {
    if (node.xray_stopped) return "stopped"
    if (!node.is_online) return "silent"
    const health = overview?.health.state
    return health === "busy" || health === "problem" ? health : "working"
}

export function Hero({ node, ways }: { node: Node; ways: OpenWay[] }) {
    const { t } = useTranslation("server")
    const confirm = useConfirm()
    const overview = useServerOverview()
    const found = useServerAddress()
    const restart = useRestart(node.id)
    const state = stateOf(node, overview.data)
    const down = state === "stopped" || state === "silent"
    const people = overview.data?.people

    const press = async () => {
        if (state === "stopped") return restart.mutate(true)
        await confirm({
            title: t("restart.title"),
            description: t(people?.connected ? "restart.desc" : "restart.descEmpty", { count: people?.connected }),
            confirmLabel: t("restart.button"),
            onConfirm: async () => { await restart.mutateAsync(false) },
        })
    }

    return (
        <section aria-labelledby="server-title" data-state={state} className="grid overflow-hidden rounded-xl border border-border bg-surface shadow-sm lg:grid-cols-[440px_minmax(0,1fr)]">
            <div className="flex min-w-0 flex-col gap-3.5 px-4 py-5 md:gap-5 md:p-8">
                <div role="status"><Swap as="div" fit on={state}>
                    <h2 id="server-title" className="text-xl font-semibold tracking-[-0.3px] md:text-[26px] md:leading-[34px]">{t(`title.${state}`)}</h2>
                    <div className="mt-1.5 text-base text-pretty text-text-secondary"><Lead state={state} health={overview.data?.health} failed={overview.isError} /></div>
                </Swap></div>
                <Facts className="md:[&>div]:grid-cols-[80px_minmax(0,1fr)_auto]">
                    <AddressFact found={found.data} waiting={found.isPending} />
                    <Numbers overview={overview.data} failed={overview.isError} retry={() => void overview.refetch()} />
                </Facts>
                <div>
                    <Button variant={down ? "default" : "outline"} className="max-md:h-11" onClick={() => void press()} loading={restart.isPending}>
                        {state === "stopped" ? <Play className="rtl:-scale-x-100" /> : <RotateCw />}
                        {t(state === "stopped" ? "restart.start" : "restart.button")}
                    </Button>
                </div>
            </div>
            <div className="flex min-w-0 items-center justify-center border-border bg-surface-alt px-4 py-6 max-lg:border-t lg:border-s lg:py-7">
                <Drawing down={down} busy={!!people?.connected} address={found.data?.ip || found.data?.saved} ways={ways} />
            </div>
        </section>
    )
}

function Lead({ state, health, failed }: { state: State; health: ServerOverview["health"] | undefined; failed: boolean }) {
    const { t } = useTranslation("server")
    if (state === "stopped" || state === "silent") return t(`lead.${state}`)
    if (!health) return failed ? null : <Late><Skeleton className="my-1 h-4 w-40" /></Late>
    const { cpu_pct: cpu, memory_pct: memory, disk_pct: disk } = health
    if (state === "problem") return disk >= memory ? t("lead.disk", { pct: Math.round(disk) }) : t("lead.memory", { pct: Math.round(memory) })
    if (state === "busy") {
        const most = Math.max(cpu, memory, disk)
        const what = most === cpu ? "busyCpu" : most === memory ? "busyMemory" : "busyDisk"
        return t(`lead.${what}`, { pct: Math.round(most) })
    }
    const minutes = Math.floor(health.uptime_seconds / 60)
    if (minutes < 1) return t("up.now")
    if (minutes < 60) return t("up.minutes", { count: minutes })
    if (minutes < 60 * 24) return t("up.hours", { count: Math.floor(minutes / 60) })
    return t("up.days", { count: Math.floor(minutes / 60 / 24) })
}

function Numbers({ overview, failed, retry }: { overview: ServerOverview | undefined; failed: boolean; retry: () => void }) {
    const { t } = useTranslation("server")
    if (!overview) {
        if (failed) return <Fact label={t("fact.people")} value={t("unknown")} detail={<TextButton onClick={retry}>{t("tryAgain")}</TextButton>} />
        return (["people", "today", "load"] as const).map((fact) => <Fact key={fact} label={t(`fact.${fact}`)} value={<Late><Skeleton className="h-5 w-32" /></Late>} />)
    }
    const { people, today, health } = overview
    const pct = { cpu: Math.round(health.cpu_pct), memory: Math.round(health.memory_pct), disk: Math.round(health.disk_pct) }
    return (
        <>
            <Fact label={t("fact.people")} value={people.total ? t("people", { online: people.connected, total: people.total }) : t("nobody")} />
            <Fact
                label={t("fact.today")}
                value={today.rx + today.tx ? t("today", { down: size(today.rx), up: size(today.tx) }) : t("nothingYet")}
            />
            <Fact label={t("fact.load")} value={t(`load.${health.state}`)} detail={t("loadDetail", pct)} />
        </>
    )
}

function AddressFact({ found, waiting }: { found: ServerAddress | undefined; waiting: boolean }) {
    const { t } = useTranslation("server")
    const address = found?.saved || found?.ip || ""
    const [open, setOpen] = useState(false)
    const save = useSaveAddress()
    const { data: certificates } = useSNIs()
    const isDomain = /[^\d.]/.test(address)
    const until = isDomain ? certificateFor(address, certificates)?.expires_at : undefined

    let detail: string | undefined
    if (isDomain) detail = until && !until.startsWith("0001") ? t("certificate", { date: day(until) }) : t("ownDomain")
    else if (address) detail = t("ownAddress")
    else if (!waiting) detail = t("noAddressSub")

    let value = isDomain ? <bdi dir="ltr">{address}</bdi> : <Mono>{address}</Mono>
    if (waiting) value = <Late><Skeleton className="h-5 w-32" /></Late>
    else if (!address) value = <>{t("noAddress")}</>

    return (
        <>
            <Fact label={t("fact.address")} value={value} detail={detail} onChange={() => setOpen(true)} disabled={waiting} />
            {open ? (
                <AddressDialog
                    address={{ kind: null, ip: "", domain: "" }}
                    desc={t("addressDesc")}
                    saving={save.isPending}
                    onClose={() => setOpen(false)}
                    // Its own address isn't written down, so the server can follow when it changes.
                    onSave={({ value }) => save.mutate(value === found?.ip && found.source !== "setting" ? "" : value, { onSuccess: () => setOpen(false) })}
                />
            ) : null}
        </>
    )
}

/** "March 18". The year only helps when it's a long way off. */
function day(date: string): string {
    const far = Date.parse(date) - Date.now() > 300 * 86_400_000
    return new Date(date).toLocaleDateString(intlLocale(), { day: "numeric", month: "long", year: far ? "numeric" : undefined })
}

function Drawing({ down, busy, address, ways }: { down: boolean; busy: boolean; address?: string; ways: OpenWay[] }) {
    const { t } = useTranslation("server")
    // The proxy always keeps its place; of the rest the fullest ones are drawn.
    const drawn = [...ways].sort((a, b) => Number(!!b.telegram) - Number(!!a.telegram) || (b.online ?? 0) - (a.online ?? 0)).slice(0, MAX_DRAWN)
    const people: MachinePerson[] = ways.filter((way) => drawn.includes(way)).map((way) => ({
        id: way.id,
        name: way.name,
        detail: way.online === null ? undefined : t("wayPeople", { count: way.online }),
        state: down ? "idle" : way.online ? "live" : "plain",
        icon: way.telegram ? Send : Users,
    }))
    const names = new Intl.ListFormat(intlLocale()).format(ways.map((way) => way.name))
    return (
        <ServerDrawing
            address={address || undefined}
            running={!down}
            busy={busy && !down}
            internet={{ state: busy && !down ? "live" : "plain" }}
            people={people}
            title={ways.length ? t("drawing", { names }) : t("drawingEmpty")}
        />
    )
}
