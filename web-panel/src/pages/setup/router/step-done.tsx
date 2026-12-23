import { useState } from "react"
import { useNavigate } from "react-router"
import { Clock } from "lucide-react"
import { Alert, AlertDescription, AlertTitle, Button } from "@nasnet-community/ui"
import { Reveal, Rows } from "@/components/motion"
import { turnOnVPN } from "@/components/network/vpn-changes"
import { ChangeDialog } from "@/components/router/change-flow"
import type { Change } from "@/components/router/use-armed-change"
import { ChangePasswordDialog } from "@/components/settings/password-card"
import { getApiBaseUrl } from "@/lib/config"
import { panelSays } from "@/lib/panel-says"
import { useNetworkOverview, useRetryVPN, useSetup } from "@/lib/queries"
import { useSaveVPNProfile, useVPNProfiles } from "@/lib/queries/use-network"
import { toast } from "@/lib/toast"
import type { VPNProfile } from "@/lib/types/network"
import { useAuthStore } from "@/store/auth-store"
import type { AfterProps } from "./after-props"
import type { LineId } from "./answers"
import { CheckRow, CopyField, Note, TextButton, type CheckState } from "./parts"
import { Screen } from "./shell"
import { clockText, useNow } from "./use-clock"
import { VpnDialog, type VpnChoice } from "./vpn-dialog"
import { notFetched, useWords } from "./words"

/** Later than this it isn't on its first tries any more. */
const FIRST_TRIES_MS = 5 * 60_000

function NextTry({ at }: { at: number | null }) {
    const { t } = useWords()
    // A router with a wrong clock would say hours, so more than a few minutes counts as unknown.
    const left = (at ?? NaN) - useNow() / 1000
    if (!(left > 0 && left <= 600)) return <>{left <= 0 ? t("done.tryingNow") : t("done.keepsTrying")}</>
    return <span className="tabular-nums">{t("done.nextTry", { time: clockText(left) })}</span>
}

export function StepDone({ run, model: m, answers }: AfterProps) {
    const { t, vpnName, vpnLine } = useWords()
    const navigate = useNavigate()
    const { data: view } = useSetup()
    const { data: overview } = useNetworkOverview()
    const username = useAuthStore((s) => s.user?.username)
    const retry = useRetryVPN()
    const [password, setPassword] = useState(false)
    const [ownVpn, setOwnVpn] = useState(false)
    const save = useSaveVPNProfile()
    const { refetch: readVpns } = useVPNProfiles(false)
    const [saving, setSaving] = useState(false)
    const [refused, setRefused] = useState("")
    // Stored but not in use yet, so another try changes it instead of adding one more.
    const [added, setAdded] = useState<VPNProfile | null>(null)
    const [change, setChange] = useState<Change | null>(null)

    const foreign = overview?.paths.find((p) => p.id === "foreign")
    // One that was turned on after the setup isn't in the run, only in the overview.
    const vpnNow = foreign?.state === "working" ? foreign.vpn : ""
    const connected = run.vpn.state === "connected"
    const later = !connected && run.vpn.source === "nasnet" ? overview?.vpns.find((v) => v.source === "own" && v.state !== "off") : undefined

    const step = (id: string) => run.steps.find((s) => s.id === id)
    const ms = (id: string) => {
        const path = id === "vpn" ? foreign : overview?.paths.find((p) => p.id === "domestic")
        const value = path?.latency_ms ?? step(id)?.latency_ms
        return value ? t("done.ms", { ms: value }) : ""
    }
    const over = vpnLine(m)?.name ?? ""
    const name = vpnNow || later?.name || vpnName(answers)
    const vpnUp = connected || vpnNow !== ""
    const vpnBusy = later ? later.state === "connecting" : run.vpn.state === "getting" || run.vpn.state === "connecting"
    // One that failed before stays a warning while the next try runs.
    const [gaveUp, setGaveUp] = useState(false)
    if (run.vpn.state === "failed" && !gaveUp) setGaveUp(true)
    // Both times are the router's, so a wrong clock doesn't matter.
    const late = Date.parse(overview?.checked_at ?? "") - Date.parse(run.started_at ?? "") > FIRST_TRIES_MS
    const starting = !vpnUp && vpnBusy && (!!later || !(gaveUp || late))
    const badLine = m.lines.find((l) => step(l.id)?.state === "failed")
    const homeBad = (["home", "wifi"] as const).find((id) => step(id)?.state === "failed")

    const row = (id: LineId) => {
        const l = m.line(id)!
        const bad = step(id)?.state === "failed"
        return <CheckRow key={id} state={bad ? "bad" : "ok"} title={l.name} text={bad ? t("done.lineSilent") : t("apply.lineAnswers")} end={bad ? t("done.down") : ""} />
    }
    const vpnState: CheckState = vpnUp ? "ok" : vpnBusy ? "busy" : "bad"
    const domesticBad = m.line("domestic") && badLine?.id === "domestic"

    const title = badLine ? t("done.titleLine", { name: badLine.name }) : homeBad ? t("done.titleHome") : vpnUp || starting ? t("done.title") : t("done.titleVpn")
    const lead = badLine ? t("done.leadLine") : homeBad ? panelSays(step(homeBad)?.detail ?? "") || t("done.leadLine")
        : vpnUp ? t("done.lead") : starting ? t("done.leadBusy", { name }) : notFetched(run) && !later ? t("done.leadVpn") : t("done.leadOwn", { name })

    const devices = overview ? overview.home.wired + overview.home.wifi : null
    const cables = m.home.ports.length > 0 ? t("done.cables", { count: m.home.ports.length }) : ""
    const silentLine = !!badLine && m.lines.length > 1 && badLine.id === "starlink"
    const homeText = m.wifi && cables ? t("done.wifiAndCables", { name: m.wifi.ssid, ports: cables }) : m.wifi?.ssid || cables

    const here = `${window.location.origin}${getApiBaseUrl()}`
    const address = run.panel_urls[0] ?? here

    const tryNow = () => retry.mutate(undefined, {
        onSuccess: () => void toast.success(t("done.tryingToast")),
        onError: (e) => void toast.error(panelSays(e.message)),
    })
    // Only the VPN: the setup may be weeks old by now, and sending it again would bring all of it back.
    const takeOwn = async ({ vpn, text }: VpnChoice) => {
        if (vpn.source === "nasnet") {
            setOwnVpn(false)
            tryNow()
            return
        }
        setSaving(true)
        setRefused("")
        try {
            const profile = await save.mutateAsync({ id: added?.id, name: vpn.name, ...(text || !added ? { raw: text } : { config: added.config }) })
            setAdded(profile)
            const vpns = await readVpns({ throwOnError: true })
            setOwnVpn(false)
            setChange({ ...turnOnVPN(profile, { profiles: vpns.data ?? [], strategy: "order", swap: true }), after: () => setAdded(null) })
        } catch (e) {
            setRefused(e instanceof Error && e.message ? panelSays(e.message) : t("review.noAnswer"))
        } finally {
            setSaving(false)
        }
    }

    return (
        <Screen
            id="done" title={title} lead={lead}
            view={{ stage: "done", wifiDevices: overview?.home.wifi, vpnNow: connected && vpnNow === vpnName(answers) ? undefined : vpnNow }}
            next={<Button onClick={() => navigate("/dashboard")}>{t("done.dashboard")}</Button>}
        >
            <Rows on={String(silentLine)}>
                {silentLine && row("starlink")}
                {m.setup !== "starlink_only" && (
                    <CheckRow
                        key="domesticSites" state={domesticBad ? "bad" : "ok"} title={t("draw.domesticSites")} end={domesticBad ? t("done.down") : ms("domestic")}
                        text={domesticBad ? t("done.lineSilent") : t("done.direct", { name: m.line("domestic")?.name ?? "" })}
                    />
                )}
                <CheckRow
                    key="vpn" state={vpnState} title={m.setup === "starlink_only" ? t("done.allSites") : t("draw.foreignSites")}
                    text={vpnUp ? t("done.vpnOver", { vpn: name, name: over }) : starting ? t("done.opensSoon") : t("done.blockedText")} end={vpnUp ? ms("vpn") : starting ? "" : t("done.blocked")}
                />
                <CheckRow key="home" state={homeBad ? "bad" : "ok"} title={t("undone.home")} text={<bdi>{homeText}</bdi>} end={homeBad ? t("apply.failed") : devices !== null && t("draw.devices", { count: devices })} />
            </Rows>
            <Reveal open={starting}><Note icon={Clock}>{t("done.connectsAlone")}</Note></Reveal>
            <Reveal open={!vpnUp && !starting}>
                <Alert variant="warning">
                    <Clock />
                    <AlertTitle>{vpnBusy ? t("done.tryingNow") : <NextTry at={later ? null : run.vpn.next_try_unix} />}</AlertTitle>
                    <AlertDescription>
                        {t("done.keeps")}
                        <span className="mt-2 flex flex-wrap gap-x-4">
                            <TextButton onClick={tryNow} disabled={retry.isPending || vpnBusy}>{t("done.tryNow")}</TextButton>
                            <TextButton onClick={() => { setRefused(""); setOwnVpn(true) }}>{t("done.ownVpn")}</TextButton>
                        </span>
                    </AlertDescription>
                </Alert>
            </Reveal>
            <CopyField label={t("done.address")} value={address} copyLabel={t("copy.address")} help={t(run.address_changes ? "done.bookmarkNew" : "done.bookmark")} />
            <Reveal open={!!view?.default_password}>
                <div className="flex items-center gap-4 border-t border-border pt-4 max-md:flex-col max-md:items-stretch max-md:gap-3">
                    <div className="flex-1">
                        <p className="font-semibold">{t("done.password")}</p>
                        <p className="text-sm text-text-secondary">{t("done.passwordText")}</p>
                    </div>
                    <Button variant="outline" className="max-md:h-11" onClick={() => setPassword(true)}>{t("done.passwordSet")}</Button>
                </div>
            </Reveal>
            <ChangePasswordDialog open={password} onOpenChange={setPassword} username={username} />
            {ownVpn && (
                <VpnDialog
                    value={{ source: "own", name: added?.name ?? "", server: "", known: !!added }} text="" start="own" busy={saving} verdicts={[]} error={refused}
                    onClose={() => setOwnVpn(false)} onSave={(choice) => void takeOwn(choice)}
                />
            )}
            <ChangeDialog change={change} onClose={() => setChange(null)} />
        </Screen>
    )
}
