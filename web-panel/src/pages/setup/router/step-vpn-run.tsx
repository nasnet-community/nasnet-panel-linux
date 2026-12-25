import { useState } from "react"
import { Link, useNavigate } from "react-router"
import { Lock } from "lucide-react"
import { Trans } from "react-i18next"
import { Button } from "@nasnet-community/ui"
import { StageList } from "@/components/home-vpn/stages"
import { stagesOf } from "@/components/home-vpn/stages-of"
import { Rows } from "@/components/motion"
import { useHomeVPN, useHomeVPNRun, useRetryHomeVPN, useSetUpHomeVPN } from "@/lib/queries/use-home-vpn"
import { toast } from "@/lib/toast"
import type { HomeVPNRun, HomeVPNView, VPNServerRequest } from "@/lib/types/home-vpn"
import type { AfterProps } from "./after-props"
import { PanelAddress, VPNHelp } from "./home-result"
import { VPN_PORT, vpnServerRequest } from "./model"
import { CheckRow, Mono, Note } from "./parts"
import { Screen } from "./shell"
import type { Away } from "./shown"
import { StepDone } from "./step-done"
import { inText } from "./text-link"
import { useHomeResult } from "./use-home-result"
import { useSignInAgain } from "./use-sign-in-again"
import { startingAway } from "./vpn-away"
import { FirstPhone } from "./vpn-first-phone"
import { VPN_TAB, asksLogin, finished, loginGone, said, whyStopped } from "./vpn-run"
import { VPSRow } from "./vpn-server-vps"
import { LoginFields } from "./vps-login"
import { useWords } from "./words"

export interface VPNRunProps extends AfterProps {
    /** null until the router told it once. */
    job: HomeVPNRun | null
    view: HomeVPNView | undefined
    /** The job can't be read right now. The page keeps asking. */
    silent: boolean
    via: Away["via"]
    /** The same for the drawing, with the address phones go to. */
    way: Pick<Away, "via" | "address">
    port: number
    /** The home internet line, by its name. */
    line: string
    person: string
}

interface SignIn {
    /** What goes on with another port. null for the job as it was. */
    move: VPNServerRequest | null
}

/** After a setup with a VPN server. It reads the router's own job, so it opens again after a reload and in another browser. */
export function StepVPNRun(props: AfterProps) {
    const { t } = useWords()
    const { data: job, isError } = useHomeVPNRun({ poll: true })
    const { data: view } = useHomeVPN()
    const [signIn, setSignIn] = useState<SignIn | null>(null)
    const [loginId, setLoginId] = useState("")
    const { answers, model, run } = props
    // The next failure is a new one.
    if (signIn && job && job.phase !== "failed") setSignIn(null)
    // Somebody took it away since, or it's a router that never had the job.
    if (job && (job.phase === "idle" || (job.phase === "done" && !job.result))) return <StepDone {...props} />

    const onVPS = (job?.way || run.vpn_server?.way) === "vps"
    const via = onVPS ? "vps" : view?.modem?.opened_by === "none" || (!view?.modem && model.vpnServer?.via === "direct") ? "direct" : "modem"
    const address = onVPS ? view?.vps?.address || answers.vpnServer.vps.address : via === "modem" && !view?.own_domain ? view?.host : ""
    const all: VPNRunProps = {
        ...props, job: job ?? null, view, silent: isError, via, way: { via, address: address || undefined },
        line: model.line("domestic")?.name ?? t("line.domesticName"),
        port: job?.result?.port || view?.port || model.vpnServer?.port || VPN_PORT,
        person: job?.result?.name || run.request?.vpn_server?.person || answers.vpnServer.person.trim() || t("vpnServer.someone"),
    }
    if (job?.phase === "done" && job.result) return <FirstPhone {...all} result={job.result} />
    if (job && (asksLogin(job) || (signIn && job.phase === "failed"))) return <SignInAgain {...all} job={job} move={signIn?.move ?? null} onHeld={setLoginId} />
    if (job?.phase === "failed") return <Failed {...all} job={job} loginId={loginId} onLoginGone={(move) => setSignIn({ move })} />
    return <HomeReady {...all} />
}

function HomeReady(props: VPNRunProps) {
    const { run, job, silent, via, way, port, line, person } = props
    const { t } = useWords()
    const navigate = useNavigate()
    const home = useHomeResult(props, true)
    const steps = job ? stagesOf(job) : []
    return (
        <Screen
            id="homeReady" title={home.good ? t("vpnServer.run.title") : home.title}
            lead={home.good ? <Trans ns="setupRouter" i18nKey="vpnServer.run.lead" components={{ tab: <Link to={VPN_TAB} className={inText} /> }} /> : home.lead}
            next={<Button type="button" onClick={() => navigate("/dashboard")}>{t("done.dashboard")}</Button>}
            view={{ stage: "done", ...home.view, away: startingAway(way, job, port, t) }}
            say={silent ? t("wan.lost") : undefined}
        >
            <Rows on={String(!!home.silentLine)}>{home.silentLine}{home.sites}{home.home}</Rows>
            <VPNHelp run={run} vpn={home.vpn} />
            <PanelAddress run={run} />
            <section className="border-t border-border pt-5">
                <div className="flex items-baseline justify-between gap-3">
                    <h2 className="font-semibold">{t("steps.vpnServer")}</h2>
                    {job && <span className="text-sm text-text-secondary tabular-nums">{t("vpnServer.run.count", { n: steps.filter(finished).length, total: steps.length })}</span>}
                </div>
                <p className="text-sm text-text-secondary">{silent ? t("wan.lost") : t("vpnServer.run.later", { name: person })}</p>
                <div className="mt-1">
                    {job ? <StageList steps={steps} way={job.way} port={port} line={line} direct={via === "direct"} /> : <ul><CheckRow state="busy" title={t("vpnServer.run.reading")} /></ul>}
                </div>
            </section>
        </Screen>
    )
}

interface FailedProps extends VPNRunProps {
    job: HomeVPNRun
    /** From signing in again. The answers have an older one, or none. */
    loginId: string
    onLoginGone: (move: SignIn["move"]) => void
}

function Failed({ job, loginId, onLoginGone, ...props }: FailedProps) {
    const { answers, model, via, way, port, line } = props
    const { t } = useWords()
    const navigate = useNavigate()
    const home = useHomeResult(props)
    const retry = useRetryHomeVPN()
    const setUp = useSetUpHomeVPN()
    const code = job.error?.code
    const free = Number(job.error?.params?.free)
    const { title, next } = whyStopped(job, port, t)
    const cut = code === "vps_unreachable" || code === "tunnel_down"

    // Another port only goes with the whole request. Its install stopped, so no port there is settled yet.
    const v = answers.vpnServer
    const other = code === "port_taken" && free
        ? vpnServerRequest({ ...answers, vpnServer: { ...v, on: true, saved: null, port: free, vps: { ...v.vps, port: free }, loginId: loginId || v.loginId } }, model)
        : null
    const canMove = other?.way === job.way

    const told = (move: SignIn["move"]) => ({
        onSuccess: () => void toast.success(t("vpnServer.failed.againToast")),
        onError: (e: unknown) => {
            if (job.way === "vps" && loginGone(e)) onLoginGone(move)
            else toast.error(t("vpnServer.failed.notAgain"), { description: said(e, t("review.noAnswer")) })
        },
    })
    const again = () => retry.mutate(undefined, told(null))
    const move = () => other && setUp.mutate(other, told(other))
    const busy = retry.isPending || setUp.isPending
    return (
        <Screen
            id="vpnFailed" title={title} lead={t("vpnServer.failed.lead")}
            back={<Button type="button" variant="outline" onClick={() => navigate("/dashboard")}>{t("done.dashboard")}</Button>}
            next={<Button type="submit" loading={busy}>{canMove ? t("vpnServer.failed.usePort", { port: free }) : t("tryAgain")}</Button>}
            onSubmit={() => !busy && (canMove ? move() : again())}
            view={{
                stage: "done", ...home.view,
                away: { ...way, state: "idle", sub: t("vpnServer.draw.notYet"), ...(cut ? { viaState: "down", note: t("vpnServer.draw.silent") } : {}) },
            }}
        >
            <StageList steps={stagesOf(job)} way={job.way} port={port} line={line} direct={via === "direct"} />
            <div className="flex flex-col gap-2 text-sm text-pretty text-text-secondary">
                <p><bdi>{next}</bdi></p>
                {code === "no_site" && <p><Link to={VPN_TAB} className={inText}>{t("vpnServer.failed.pickSite")}</Link></p>}
                {job.way === "vps" && (
                    <p>{code === "vps_unreachable" && `${t("vpnServer.failed.gone")} `}<Link to={VPN_TAB} className={inText}>{t("vpnServer.otherWay")}</Link></p>
                )}
            </div>
        </Screen>
    )
}

interface SignInAgainProps extends VPNRunProps, SignIn {
    job: HomeVPNRun
    onHeld: (loginId: string) => void
}

function SignInAgain({ job, move, onHeld, ...props }: SignInAgainProps) {
    const { answers, model, view, way, port, line } = props
    const { t } = useWords()
    const navigate = useNavigate()
    const home = useHomeResult(props)
    const user = view?.vps?.user || answers.vpnServer.vps.user
    const { login, wrong, busy, send, type } = useSignInAgain({ user, move, line: model.line("domestic")?.portId, onHeld })
    // Signing in is what this page is for, so its stage isn't in the list.
    const steps = stagesOf(job).filter((s) => s.id !== "sign_in")
    const refused = job.error?.code === "vps_login" ? whyStopped(job, port, t) : null

    return (
        <Screen
            id="signInAgain" title={refused?.title ?? t("vpnServer.signAgain.title")} lead={refused?.next ?? t("vpnServer.signAgain.lead")}
            back={<Button type="button" variant="outline" onClick={() => navigate("/dashboard")}>{t("vpnServer.scan.later")}</Button>}
            next={<Button type="submit" loading={busy}>{t("vpnServer.signAgain.go")}</Button>}
            onSubmit={() => void send()}
            view={{ stage: "done", ...home.view, away: { ...way, state: "idle", sub: t("vpnServer.draw.notYet"), answers: true } }}
        >
            <VPSRow address={way.address ?? ""} more={<Trans ns="setupRouter" i18nKey="vpnServer.signAgain.user" values={{ user }} components={{ user: <Mono /> }} />} onChange={() => navigate(VPN_TAB)} />
            <div className="flex flex-col gap-4">
                <LoginFields value={login} onChange={type} error={wrong} />
                <Note icon={Lock}>{t("vpnServer.signAgain.once", { line })}</Note>
            </div>
            <section>
                <div className="flex items-baseline justify-between gap-3">
                    <h2 className="font-semibold">{t("steps.vpnServer")}</h2>
                    <span className="text-sm text-text-secondary tabular-nums">{t("vpnServer.signAgain.left", { count: steps.filter((s) => !finished(s)).length })}</span>
                </div>
                <div className="mt-1"><StageList steps={steps} way={job.way} port={port} line={line} waits /></div>
            </section>
        </Screen>
    )
}
