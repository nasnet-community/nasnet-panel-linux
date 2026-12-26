import { useEffect, useId, useMemo, useState } from "react"
import { CircleAlert, Clock, TriangleAlert } from "lucide-react"
import { Alert, AlertDescription, AlertTitle, Button, Checkbox, cn } from "@nasnet-community/ui"
import { Reveal, Swap } from "@/components/motion"
import { toast } from "@/lib/toast"
import type { Verdict } from "@/lib/types/network"
import type { Answers, Secrets } from "./answers"
import { HomeDialog } from "./home-dialog"
import type { Line, Part, Step } from "./model"
import { ErrorText, Fact, Mono, Note, PortNames, Small, TextButton } from "./parts"
import { Screen, WHY_ID } from "./shell"
import { Unread } from "./unread"
import { rowOf, usePlan, verdictText, type ReviewRow } from "./use-plan"
import { VerdictLines } from "./verdict-lines"
import { VPNAddressDialog } from "./vpn-address-dialog"
import { plannedAway } from "./vpn-away"
import { VpnDialog } from "./vpn-dialog"
import { WithIP } from "./vpn-server-public"
import { useWizard } from "./wizard-context"
import { useWords } from "./words"

const NO_VERDICTS: Verdict[] = []

export function StepReview() {
    const w = useWizard()
    const { answers, secrets, model: m, reading, update, setSecret, request, plan: ask, refused } = w
    const { t, vpnName } = useWords(w.detection.running)
    const id = useId()
    const [dialog, setDialog] = useState<"vpn" | "home" | "address" | null>(null)
    const [saving, setSaving] = useState(false)
    const [notes, setNotes] = useState<{ verdicts: Verdict[]; error: string }>({ verdicts: NO_VERDICTS, error: "" })
    const [agreed, setAgreed] = useState("")

    const unread = Object.values(reading).filter((r) => !r.known)
    const lineProblem = m.lines.find((l) => l.problem)
    const server = m.vpnServer
    const ready = unread.length === 0 && !lineProblem && !m.wifiProblem && !m.vpnMissing && !server?.problem
    // It says so when the lines chosen now take away what this router has.
    const hadServer = !!answers.vpnServer.saved?.on
    const first = answers.vpnServer.saved ? undefined : t("vpnServer.review.first", { name: answers.vpnServer.person.trim() })
    const full = useMemo(() => (ready ? request() : null), [ready, request])
    const plan = usePlan(full, ask)

    const verdicts = plan.plan?.verdicts ?? refused?.verdicts ?? NO_VERDICTS
    const at = (row: ReviewRow) => <VerdictLines verdicts={verdicts.filter((v) => v.level !== "confirm" && rowOf(v) === row)} />
    const rejected = verdicts.some((v) => v.level === "reject")
    const questions = verdicts.filter((v) => v.level === "confirm")
    const question = questions.map((v) => v.message).join()
    const yes = question !== "" && agreed === question

    // The router keeps a login for half an hour. Without it the step has to ask for it again.
    const lostLogin = answers.vpnServer.loginId !== "" && verdicts.some((v) => v.level === "reject" && v.field === "vpn_server.vps.login_id")
    useEffect(() => {
        if (lostLogin) update((a) => ({ vpnServer: { ...a.vpnServer, loginId: "" } }))
    }, [lostLogin, update])

    const why = () => {
        if (unread.length > 0) return t(unread.some((r) => r.failed && !r.busy) ? "why.unread" : "why.review.checking")
        if (lineProblem) return t("why.review.line", { name: lineProblem.name })
        if (m.vpnMissing) return t("why.review.vpn")
        if (m.wifiProblem) return t(`why.wifi.${m.wifiProblem}`)
        if (server?.problem) return t("vpnServer.why.vps")
        if (plan.checking) return t("why.review.checking")
        if (rejected) return t("why.review.rejected")
        return questions.length > 0 && !yes ? t("why.review.confirm") : undefined
    }
    const stop = why()

    /** Closes only when the router has nothing against it. */
    const save = async (change: Partial<Answers>, secret: Partial<Secrets>, rows: ReviewRow[]) => {
        setSaving(true)
        setNotes({ verdicts: NO_VERDICTS, error: "" })
        const accept = () => {
            update(change)
            if (secret.vpn !== undefined) setSecret("vpn", secret.vpn)
            setDialog(null)
            toast.success(t("review.saved"))
        }
        try {
            const answer = await ask(request(change, secret))
            const mine = answer.verdicts.filter((v) => rows.includes(rowOf(v)))
            if (mine.some((v) => v.level === "reject")) setNotes({ verdicts: mine, error: "" })
            else accept()
        } catch {
            // Nobody to ask right now. The review asks again before anything is applied.
            accept()
        } finally {
            setSaving(false)
        }
    }
    const open = (which: "vpn" | "home" | "address") => {
        setNotes({ verdicts: NO_VERDICTS, error: "" })
        setDialog(which)
    }

    const change = (what: string, onClick: () => void) => <TextButton aria-label={t("changeOf", { what })} onClick={onClick}>{t("change")}</TextButton>
    const to = (step: Step) => () => w.go(step, true)
    /** On a second setup: whether this part becomes another. */
    const tag = (part: Part) => {
        if (!w.standing) return null
        const same = w.standing.stays[part]
        return (
            <span className={cn("block text-xs max-md:ms-2 max-md:inline", !same && "font-medium text-foreground")}>
                <Swap on={same}>{same ? t("review.stays") : t("review.changes")}</Swap>
            </span>
        )
    }

    const lineWords = (l: Line) => {
        const { byHand, join } = answers[l.id]
        return (
            <span key={l.id} className="block not-first:mt-2">
                {l.via === "wifi" ? t("review.overWifi", { name: l.name }) : <>{t("review.lineOn", { name: l.name })} <Mono>{l.portName || "?"}</Mono></>}
                <Small>
                    {m.lines.length > 1 ? t(`review.uses.${l.id}`) : t(`review.usesAll.${l.id}`)}
                    {l.via === "wifi" && join && <span className="block">{t("review.joins", { name: join.ssid })}</span>}
                    {byHand && <span className="block">{t("review.byHand")} <Mono>{byHand.address}</Mono></span>}
                </Small>
                {l.unplugged && !l.problem && (
                    <span className="mt-1.5 flex gap-1.5 text-sm leading-[1.125rem] font-normal text-warning-text">
                        <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />{t("review.unplugged")}
                    </span>
                )}
                {l.problem && reading.ports.known && <ErrorText className="mt-1.5 font-normal">{t(l.problem === "wifiPassword" ? "review.wifiAgain" : "review.lineOpen", { name: l.name })}</ErrorText>}
                {at(l.id)}
            </span>
        )
    }
    const range = m.home.range
    const shortRange = range && !m.home.address.includes("/")

    return (
        <>
            <Screen
                id="review" title={t("review.title")} lead={answers.again ? t("review.leadAgain") : t("review.lead")}
                back={<Button variant="outline" onClick={w.back} disabled={w.applying}>{t("back")}</Button>} why={stop}
                next={<Button type="submit" disabled={!!stop} loading={w.applying} aria-describedby={WHY_ID}>{t("review.apply")}</Button>}
                onSubmit={() => !stop && !w.applying && w.apply(request({}, {}, yes))}
                view={{ stage: "review", current: m.steps.length - 1, away: server ? plannedAway(server, answers.vpnServer, first) : undefined }}
            >
                <Reveal open={!!refused?.message}><Alert variant="destructive"><CircleAlert /><AlertTitle>{t("review.notApplied")}</AlertTitle><AlertDescription>{refused?.message}</AlertDescription></Alert></Reveal>
                <dl>
                    <Fact label={t("review.lines")} tag={tag("lines")} action={change(t("review.lines"), to("wan"))}>{m.lines.map(lineWords)}{at("lines")}</Fact>
                    <Fact label="VPN" tag={tag("vpn")} action={change("VPN", () => open("vpn"))}>
                        <bdi>{vpnName(answers)}</bdi>
                        <Small>{answers.vpn.source === "nasnet" ? t(w.standing?.stays.vpn ? "review.vpnKept" : "review.vpnFree") : answers.vpn.server ? <>{t("review.vpnServer")} <Mono>{answers.vpn.server}</Mono></> : t("vpn.own")}</Small>
                        {m.vpnMissing && <ErrorText className="mt-1.5 font-normal">{t("review.vpnAgain")}</ErrorText>}
                        {at("vpn")}
                    </Fact>
                    {!reading.wifi.known && <Fact label={t("review.wifi")}><Unread what="wifi" reading={reading.wifi} /></Fact>}
                    {m.card && (
                        <Fact label={t("review.wifi")} tag={tag("wifi")} action={change(t("review.wifi"), to("wifi"))}>
                            {m.wifi ? m.wifi.ssid ? m.wifi.names.map((name) => <bdi key={name} className="block">{name}</bdi>) : t("draw.noName") : t("review.noWifi")}
                            <Small>{!m.wifi ? t("review.noWifiText") : m.wifi.names.length > 1 ? t("review.splitBands") : m.wifi.both ? t("review.bothBands") : t("review.oneBand")}</Small>
                            {m.wifiProblem === "again" && <ErrorText className="mt-1.5 font-normal">{t("wifi.typeAgain")}</ErrorText>}
                            {at("wifi")}
                        </Fact>
                    )}
                    {!reading.ports.known ? <Fact label={t("review.homePorts")}><Unread what="ports" reading={reading.ports} /></Fact> : (
                        <Fact label={t("review.homePorts")} tag={tag("homePorts")} action={change(t("review.homePorts"), () => open("home"))}>
                            {m.home.ports.length > 0 ? <PortNames names={m.home.ports.map((p) => p.if_name)} /> : t("review.noPorts")}
                            <Small>{m.home.ports.length > 0 ? t("review.portsText") : t("review.noPortsText")}</Small>
                            {at("homePorts")}
                        </Fact>
                    )}
                    <Fact label={t("review.homeAddress")} tag={tag("homeAddress")} action={reading.ports.known && change(t("review.homeAddress"), () => open("home"))}>
                        <Mono>{m.home.address}</Mono>
                        {range && <Small>{shortRange ? t("home.rangeShort", { low: range[0].replace(/^.*\./, "."), high: range[1].replace(/^.*\./, "."), from: range[0], to: range[1] }) : t("home.range", { low: range[0], high: range[1] })}</Small>}
                        {at("homeAddress")}
                    </Fact>
                    {(server || hadServer) && (
                        <Fact
                            label={t("steps.vpnServer")} tag={tag("vpnServer")}
                            action={change(t("steps.vpnServer"), !server ? to("choose") : server.way === "public_ip" ? () => open("address") : to("vpnServer"))}
                        >
                            {!server ? t("vpnServer.review.off") : t(server.way === "vps" ? "vpnServer.vps.title" : "vpnServer.public.title")}
                            {server ? (
                                <>
                                    <Small>{server.address ? <WithIP say="review.at" ip={server.address} port={server.port} /> : t("vpnServer.review.port", { port: server.port })}</Small>
                                    {first && <Small>{first}</Small>}
                                </>
                            ) : <Small>{t("vpnServer.review.offText")}</Small>}
                            {server?.problem === "login" && <ErrorText className="mt-1.5 font-normal">{t("vpnServer.review.loginAgain")}</ErrorText>}
                            {at("vpnServer")}
                        </Fact>
                    )}
                </dl>
                <Reveal open={verdicts.some((v) => v.level !== "confirm" && rowOf(v) === "general")} className="-mt-3">{at("general")}</Reveal>
                <Reveal open={questions.length > 0}>
                    <Alert variant="warning">
                        <TriangleAlert />
                        <AlertTitle>{t("review.sure")}</AlertTitle>
                        <AlertDescription>
                            {questions.map((v) => <p key={v.message}><bdi>{verdictText(v)}</bdi></p>)}
                            <label htmlFor={`${id}-yes`} className="mt-3 flex cursor-pointer items-center gap-2 font-medium text-foreground max-md:min-h-11">
                                <Checkbox id={`${id}-yes`} checked={yes} onCheckedChange={(v) => setAgreed(v === true ? question : "")} />
                                {t("review.yes")}
                            </label>
                        </AlertDescription>
                    </Alert>
                </Reveal>
                <Reveal open={plan.failed} role="status" className="text-sm text-text-secondary">{t("review.noCheck")} <TextButton onClick={plan.again}>{t("tryAgain")}</TextButton></Reveal>
                <Note icon={Clock}>{t("review.promise")}</Note>
            </Screen>
            {dialog === "vpn" && (
                <VpnDialog
                    value={answers.vpn} text={secrets.vpn} busy={saving} {...notes} onClose={() => setDialog(null)}
                    onSave={({ vpn, text }) => void save({ vpn }, { vpn: text }, ["vpn"])}
                />
            )}
            {dialog === "address" && (
                <VPNAddressDialog
                    host={answers.vpnServer.host} ip={answers.vpnServer.found} busy={saving} {...notes} onClose={() => setDialog(null)}
                    onSave={(host) => void save({ vpnServer: { ...answers.vpnServer, host } }, {}, ["vpnServer"])}
                />
            )}
            {dialog === "home" && (
                <HomeDialog busy={saving} {...notes} onClose={() => setDialog(null)} onSave={(home) => void save({ home }, {}, ["homePorts", "homeAddress"])} />
            )}
        </>
    )
}
