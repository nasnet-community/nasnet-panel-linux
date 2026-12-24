import { useState, type ReactNode } from "react"
import { Link, useNavigate } from "react-router"
import { ChevronRight, Clock } from "lucide-react"
import { Trans } from "react-i18next"
import { Button } from "@nasnet-community/ui"
import { AppLinks, NumberedStep, QrCard } from "@/components/home-vpn/connect"
import { usePhoneWait, type PhoneStep } from "@/components/home-vpn/use-phone-wait"
import { Reveal } from "@/components/motion"
import { intlLocale } from "@/i18n/format"
import { ApiError } from "@/lib/api"
import { appsFor, detectPlatform } from "@/lib/client-apps"
import { useNetworkOverview } from "@/lib/queries"
import { useHomeVPNCheck, useHomeVPNFirst } from "@/lib/queries/use-home-vpn"
import { toast } from "@/lib/toast"
import type { HomeVPNRunResult } from "@/lib/types/home-vpn"
import type { FirstConnection } from "@/lib/types/setup"
import { CopyIcon, RecordTable } from "../server/parts"
import { useCopy } from "../server/use-copy"
import { OwnPassword, VPNHelp } from "./home-result"
import { CheckRow, Note, TextButton } from "./parts"
import { Screen } from "./shell"
import { StepDone } from "./step-done"
import type { VPNRunProps } from "./step-vpn-run"
import { inText } from "./text-link"
import { useHomeResult } from "./use-home-result"
import { noPhoneAway } from "./vpn-away"
import { VPN_TAB } from "./vpn-run"
import { useWords } from "./words"

const APPS = appsFor("vless_reality")

interface PhoneProps extends VPNRunProps {
    result: HomeVPNRunResult
    /** The router doesn't answer. On a phone with its Wi-Fi off that is what should happen. */
    lost: boolean
    onStuck: () => void
}

const Text = ({ children }: { children: ReactNode }) => <p className="text-sm text-pretty text-text-secondary">{children}</p>

/** The code for the first person, then whether their phone came in. */
export function FirstPhone(props: VPNRunProps & { result: HomeVPNRunResult }) {
    const first = useHomeVPNFirst(props.result.subscription_id)
    const { data } = first
    const [step, go] = useState<PhoneStep>("scan")
    const { before, waitAgain } = usePhoneWait({ data, step, go })

    // The person was removed since, so there is no code to show.
    if (first.error instanceof ApiError && first.error.status === 404) return <StepDone {...props} />
    if (data?.connected) return <Connected {...props} first={data} />
    const all: PhoneProps = { ...props, lost: first.isError, onStuck: () => go("no-connection") }
    if (step === "no-connection") return <NoPhone {...all} first={before ?? data} check={first.refetch} show={() => { waitAgain(); go("scan") }} />
    return detectPlatform() === "desktop" ? <Scan {...all} /> : <ThisPhone {...all} />
}

function useCode({ result, person }: PhoneProps) {
    const { t } = useWords()
    const navigate = useNavigate()
    const [copied, copy] = useCopy()
    return {
        copied,
        copy: () => void copy(result.link, t("vpnServer.scan.copied")),
        later: () => {
            toast.success(t("vpnServer.scan.laterToast", { name: person }))
            navigate("/dashboard")
        },
    }
}

/** Said while the router doesn't answer; the page keeps asking. */
function Lost({ lost }: { lost: boolean }) {
    const { t } = useWords()
    return <div role="status"><Reveal open={lost}><Text>{t("wan.lost")}</Text></Reveal></div>
}

function Scan(props: PhoneProps) {
    const { result, person, way, lost, onStuck } = props
    const { t } = useWords()
    const { copied, copy, later } = useCode(props)
    const { view } = useHomeResult(props)
    return (
        <Screen
            id="scan" title={t("vpnServer.scan.title", { name: person })} lead={t("vpnServer.scan.lead", { name: person })}
            back={<Button type="button" variant="outline" onClick={later}>{t("vpnServer.scan.later")}</Button>}
            next={<TextButton className="max-md:flex-1 max-md:justify-center" onClick={onStuck}>{t("vpnServer.scan.not")}</TextButton>}
            view={{
                stage: "done", ...view, code: { link: result.link, name: person },
                away: { ...way, state: "wait", name: t("vpnServer.scan.phone", { name: person }), sub: t("vpnServer.scan.waiting"), viaState: "live" },
            }}
        >
            <div>
                <ol>
                    <NumberedStep n={1} title={t("vpnServer.scan.wifiOff")}><Text>{t("vpnServer.scan.wifiOffText")} {t("vpnServer.scan.noApp")}</Text></NumberedStep>
                    <NumberedStep n={2} title={t("vpnServer.scan.scan")}>
                        <Text>{t("vpnServer.scan.scanText")}</Text>
                        <dl className="mt-2 flex flex-col gap-1 text-sm max-md:gap-3">
                            {(["android", "ios"] as const).map((system) => (
                                <div key={system} className="grid grid-cols-[88px_minmax(0,1fr)] gap-2">
                                    <dt className="text-muted-foreground">{t(`vpnServer.scan.${system}`)}</dt>
                                    <dd><AppLinks apps={APPS[system]} /></dd>
                                </div>
                            ))}
                        </dl>
                    </NumberedStep>
                    <NumberedStep n={3} title={t("vpnServer.scan.connect")}><Text>{t("vpnServer.scan.connectText")}</Text></NumberedStep>
                </ol>
                <div className="flex items-center gap-4 border-t border-border-subtle pt-4">
                    <div className="flex-1">
                        <p className="font-semibold">{t("vpnServer.scan.computer")}</p>
                        <Text><Trans ns="setupRouter" i18nKey="vpnServer.scan.computerText" components={{ app: <a href={APPS.desktop[0].url} target="_blank" rel="noreferrer" className={inText} /> }} /></Text>
                    </div>
                    <Button type="button" variant="outline" className="max-md:h-11" onClick={copy}><CopyIcon copied={copied} />{t("vpnServer.scan.copy")}</Button>
                </div>
            </div>
            <div className="flex flex-1 flex-col justify-end gap-3">
                <Lost lost={lost} />
                <Note icon={Clock}><Trans ns="setupRouter" i18nKey="vpnServer.scan.stays" values={{ name: person }} components={{ tab: <Link to={VPN_TAB} className={inText} /> }} /></Note>
            </div>
        </Screen>
    )
}

/** On a phone: it can't scan its own screen, so an app opens the link. */
function ThisPhone(props: PhoneProps) {
    const { result, person, way, lost, onStuck } = props
    const { t } = useWords()
    const { copied, copy, later } = useCode(props)
    const { view } = useHomeResult(props)
    const [app] = APPS[detectPlatform() === "ios" ? "ios" : "android"]
    return (
        <Screen
            id="scan" title={t("vpnServer.phone.title")} lead={t("vpnServer.phone.lead", { name: person })}
            back={<Button type="button" variant="outline" onClick={later}>{t("vpnServer.scan.later")}</Button>}
            next={<TextButton className="max-md:flex-1 max-md:justify-center" onClick={onStuck}>{t("vpnServer.scan.not")}</TextButton>}
            view={{ stage: "done", ...view, away: { ...way, state: "wait", name: t("vpnServer.draw.thisPhone"), sub: t("vpnServer.draw.notConnected"), viaState: "live" } }}
        >
            <ol>
                <NumberedStep n={1} title={t("vpnServer.phone.open")}>
                    <Text><Trans ns="setupRouter" i18nKey="vpnServer.phone.get" values={{ app: app.name }} components={{ app: <a href={app.url} target="_blank" rel="noreferrer" className={inText} /> }} /></Text>
                    <div className="mt-3 grid gap-2">
                        {app.open && <Button asChild className="h-11"><a href={app.open(result.link)}>{t("vpnServer.phone.openIn", { app: app.name })}</a></Button>}
                        <Button type="button" variant="outline" className="h-11" onClick={copy}><CopyIcon copied={copied} />{t("vpnServer.scan.copy")}</Button>
                    </div>
                </NumberedStep>
                <NumberedStep n={2} title={t("vpnServer.phone.wifiOff")}><Text>{t("vpnServer.scan.wifiOffText")}</Text></NumberedStep>
                <NumberedStep n={3} title={t("vpnServer.scan.connect")}><Text>{t("vpnServer.phone.connectText")}</Text></NumberedStep>
                <NumberedStep n={4} title={t("vpnServer.phone.back")}><Text>{t("vpnServer.phone.backText")}</Text></NumberedStep>
            </ol>
            <Lost lost={lost} />
            <div className="border-t border-border pt-5">
                <h2 className="font-semibold">{t("vpnServer.phone.another")}</h2>
                <Text>{t("vpnServer.phone.anotherText", { name: person })}</Text>
                <div className="mt-4 flex justify-center">
                    <QrCard value={result.link} size={228} label={t("vpnServer.scan.qr", { name: person })} />
                </div>
            </div>
        </Screen>
    )
}

function Connected({ first, ...props }: VPNRunProps & { first: FirstConnection }) {
    const { run, via, way, port, person } = props
    const { t } = useWords()
    const navigate = useNavigate()
    const home = useHomeResult(props)
    const at = first.at ? new Date(first.at).toLocaleTimeString(intlLocale(), { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }) : undefined
    return (
        <Screen
            id="connected" title={t("vpnServer.connected.title", { name: person })} lead={t("vpnServer.connected.lead")}
            next={<Button type="button" onClick={() => navigate("/dashboard")}>{t("done.dashboard")}</Button>}
            view={{ stage: "done", ...home.view, away: { ...way, state: "live", count: 1, name: t("vpnServer.scan.phone", { name: person }), sub: t("vpnServer.draw.connected") } }}
        >
            <div>
                <ul>
                    <CheckRow state="ok" title={t("vpnServer.connected.reached")} text={t(`vpnServer.connected.${via}`, { port })} end={at} />
                    {home.silentLine}
                    {home.sites}
                </ul>
                <Link
                    to={VPN_TAB}
                    className="grid grid-cols-[minmax(0,1fr)_16px] items-center gap-3 border-t border-border-subtle py-3.5 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
                >
                    <span>
                        <span className="block font-semibold">{t("vpnServer.connected.another")}</span>
                        <span className="block text-sm text-text-secondary">{t("vpnServer.connected.anotherText")}</span>
                    </span>
                    <ChevronRight aria-hidden className="size-4 text-muted-foreground rtl:-scale-x-100" />
                </Link>
            </div>
            <VPNHelp run={run} vpn={home.vpn} />
            <OwnPassword />
        </Screen>
    )
}

interface NoPhoneProps extends PhoneProps {
    first: FirstConnection | undefined
    check: () => Promise<{ data?: FirstConnection; isError: boolean }>
    show: () => void
}

function NoPhone({ first, check, show, ...props }: NoPhoneProps) {
    const { view, via, way, port, person, lost } = props
    const { t } = useWords()
    const home = useHomeResult(props)
    const { data: overview } = useNetworkOverview()
    const { data: last } = useHomeVPNCheck({ enabled: via !== "vps" })
    const [asking, setAsking] = useState(false)
    const line = last?.public_ip
    const sendTo = line?.forward.to_address || overview?.lines.find((l) => l.slot === "domestic")?.address || ""
    const minutes = Math.floor((first?.seconds_waiting ?? 0) / 60)

    // Something did come in, so the way is open and the code is what doesn't fit.
    const arrived = !!first?.port_reached
    const open = arrived || view?.modem?.outside === "reached" || line?.call === "ok"
    const vps = via === "vps"
    const modem = via === "modem" && !open
    const count = arrived ? 2 : vps ? 2 : modem ? 3 : 2

    const where = vps ? "vps" : "port"
    const lead = arrived ? t(`vpnServer.noPhone.${where}.arrived`, { port })
        : `${minutes > 0 ? t(`vpnServer.noPhone.${where}.nothing`, { port, count: minutes }) : t(`vpnServer.noPhone.${where}.nothingYet`, { port })} ${t(`vpnServer.noPhone.check${count}`)}`

    const again = async () => {
        setAsking(true)
        const { data, isError } = await check()
        setAsking(false)
        if (isError) toast.error(t("wan.lost"))
        else if (!data?.connected) toast.info(t("vpnServer.noPhone.still"))
    }

    const modemPage = line?.gateway ? <a className={inText} href={`http://${line.gateway}`} target="_blank" rel="noreferrer">{t("vpnServer.guide.openModem")}</a> : null
    const steps: { title: string; body: ReactNode }[] = arrived
        ? (["code", "clock"] as const).map((id) => ({ title: t(`vpnServer.noPhone.${id}`), body: <Text>{t(`vpnServer.noPhone.${id}Text`, { name: person })}</Text> }))
        : [
            ...(vps ? [] : [{ title: t("vpnServer.noPhone.wifi"), body: <Text>{t("vpnServer.noPhone.wifiText")}</Text> }]),
            { title: t("vpnServer.noPhone.on"), body: <Text>{t("vpnServer.noPhone.onText", { name: person })}</Text> },
            ...(modem ? [{
                title: t("vpnServer.noPhone.modem"),
                body: (
                    <>
                        <Text>{t("vpnServer.noPhone.modemText")} {modemPage}</Text>
                        <div className="mt-2.5">
                            <RecordTable
                                rows={[
                                    { label: t("vpnServer.guide.protocol"), value: "TCP" },
                                    { label: t("vpnServer.noPhone.portName"), value: String(port) },
                                    ...(sendTo ? [{ label: t("vpnServer.noPhone.sendTo"), value: sendTo, copy: true }] : []),
                                ]}
                            />
                        </div>
                    </>
                ),
            }] : []),
            ...(vps ? [{
                title: t("vpnServer.noPhone.provider"),
                body: (
                    <>
                        <Text>{t("vpnServer.noPhone.providerText")}</Text>
                        <div className="mt-2.5">
                            <RecordTable
                                rows={[
                                    { label: t("vpnServer.noPhone.direction"), value: t("vpnServer.noPhone.incoming"), plain: true },
                                    { label: t("vpnServer.guide.protocol"), value: "TCP" },
                                    { label: t("vpnServer.noPhone.portName"), value: String(port), copy: true },
                                    { label: t("vpnServer.noPhone.from"), value: t("vpnServer.noPhone.anywhere"), plain: true },
                                ]}
                            />
                        </div>
                    </>
                ),
            }] : []),
        ]
    const shared = line?.shared === "yes" ? "likely" : (line?.shared ?? "unknown")
    const rest = arrived ? t("vpnServer.noPhone.allRight2") : open && !vps ? t("vpnServer.noPhone.isOpen")
        : `${t(`vpnServer.noPhone.allRight${count}`)}${vps ? "" : ` ${t(`vpnServer.noPhone.${shared}`)}`}`

    return (
        <Screen
            id="noPhone" title={t("vpnServer.noPhone.title", { name: person })} lead={lead}
            back={<Button type="button" variant="outline" onClick={show}>{t("vpnServer.noPhone.show")}</Button>}
            next={<Button type="submit" loading={asking}>{t("wan.checkAgain")}</Button>}
            onSubmit={() => void (asking || again())}
            view={{ stage: "done", ...home.view, away: noPhoneAway(way, t("vpnServer.scan.phone", { name: person }), port, open, t) }}
        >
            <ol>{steps.map(({ title, body }, i) => <NumberedStep key={title} n={i + 1} title={title}>{body}</NumberedStep>)}</ol>
            <Text>{rest} <Link to={VPN_TAB} className={inText}>{t(vps || open ? "vpnServer.otherWay" : "vpnServer.noPhone.useVps")}</Link></Text>
            <Lost lost={lost} />
        </Screen>
    )
}
