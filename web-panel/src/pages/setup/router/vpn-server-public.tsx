import { useState, type ReactNode } from "react"
import { RefreshCw, TriangleAlert } from "lucide-react"
import { Trans } from "react-i18next"
import { Alert, AlertDescription, AlertTitle, Button } from "@nasnet-community/ui"
import { PortDialog } from "@/components/home-vpn/port-dialog"
import { Reveal, Rows, Swap } from "@/components/motion"
import { panelSays } from "@/lib/panel-says"
import type { PublicIPCheck } from "@/lib/types/home-vpn"
import { RecordTable } from "../server/parts"
import { hasPeople } from "./answers"
import { apart } from "./names"
import { CheckRow, Mono, TextButton } from "./parts"
import { textLink } from "./text-link"
import type { PublicIP } from "./use-public-ip"
import { useWizard } from "./wizard-context"
import { useWords } from "./words"

const Small = ({ children }: { children: ReactNode }) => <p className="text-sm text-pretty text-text-secondary">{children}</p>

/** A sentence of the VPN server with an address in it. */
export function WithIP({ say, ip, port, line = "" }: { say: string; ip?: string; port?: number; line?: string }) {
    return <Trans ns="setupRouter" i18nKey={`vpnServer.${say}`} values={{ ip, port, line: apart(line) }} components={{ ip: <Mono /> }} />
}

/** For when the modem gave 443 to something else at home. */
const OTHER_PORT = 8443

interface FoundProps {
    answer: PublicIPCheck
    ip: PublicIP
    /** Asks which port phones should use. */
    onPort: () => void
}

function PickPort({ onClick }: { onClick: () => void }) {
    const { t } = useWords()
    return <TextButton onClick={onClick}>{t("vpnServer.guide.pickPort")}</TextButton>
}

/** Something on this router has the port already. */
function Taken({ answer: a, ip, onPort }: FoundProps) {
    const { t } = useWords()
    return (
        <div className="flex flex-col gap-3">
            <ul>
                <CheckRow
                    state="warn" title={t("vpnServer.taken.title", { port: ip.port })} text={t("vpnServer.taken.text", { holder: panelSays(a.port_taken_by) })}
                    end={<TextButton onClick={ip.again} disabled={ip.checking}>{t("wan.checkAgain")}</TextButton>}
                />
            </ul>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                {a.port_free ? <Button type="button" variant="outline" className="max-md:h-11" onClick={() => ip.pickPort(a.port_free)}>{t("vpnServer.guide.otherPort", { port: a.port_free })}</Button> : null}
                <PickPort onClick={onPort} />
            </div>
        </div>
    )
}

/** What to add on the modem by hand. */
function Guide({ answer: a, ip, onPort }: FoundProps) {
    const { answers, model: m } = useWizard()
    const { t } = useWords()
    const { from_port, to_address, to_port } = a.forward
    const reason = a.result === "no_public_ip" ? "twoModems" : a.reason === "port_taken" && !a.modem.taken_by ? "taken_unknown" : a.reason || "no_answer"
    // Without a second line there is nothing to call from.
    const cantCall = answers.vpnServer.again && !a.called && (a.call === "no_outside_line" || a.call === "no_address" || !m.line("starlink"))
    return (
        <div className="flex flex-col gap-3">
            <div>
                <h2 className="font-semibold">{t("vpnServer.guide.title")}</h2>
                <Small>
                    <WithIP say={`guide.${reason}`} ip={a.modem.taken_by} port={from_port} />{" "}
                    {a.gateway ? <WithIP say="guide.look" ip={a.gateway} /> : t("vpnServer.guide.lookPlain")}
                </Small>
            </div>
            <RecordTable
                rows={[
                    { label: t("vpnServer.guide.outsidePort"), value: String(from_port), copy: true },
                    { label: t("vpnServer.guide.protocol"), value: "TCP" },
                    { label: t("vpnServer.guide.toAddress"), value: to_address, copy: true },
                    { label: t("vpnServer.guide.toPort"), value: String(to_port), copy: true },
                ]}
            />
            {a.outside_address && a.result !== "no_public_ip" ? <Small><WithIP say="guide.sees" ip={a.outside_address} /></Small> : null}
            <Small><WithIP say="guide.keep" ip={to_address} /></Small>
            {a.shared === "likely" ? <Small>{t("vpnServer.guide.shared")}</Small> : null}
            {cantCall ? <Small>{t("vpnServer.guide.firstPhone")}</Small> : null}
            <div className="flex flex-wrap gap-x-4 gap-y-2">
                {a.reason === "port_taken" && from_port !== OTHER_PORT ? <TextButton onClick={() => ip.pickPort(OTHER_PORT)}>{t("vpnServer.guide.otherPort", { port: OTHER_PORT })}</TextButton> : null}
                <PickPort onClick={onPort} />
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
                <Button type="button" variant="outline" className="max-md:h-11" onClick={ip.again} loading={ip.checking}><RefreshCw />{t("wan.checkAgain")}</Button>
                {a.gateway ? <a className={textLink} href={`http://${a.gateway}`} target="_blank" rel="noreferrer">{t("vpnServer.guide.openModem")}</a> : null}
            </div>
        </div>
    )
}

function NoPublicIP({ ip, onVPS }: { ip: PublicIP; onVPS: () => void }) {
    const { update } = useWizard()
    const { t } = useWords()
    return (
        <div className="flex flex-col gap-4">
            <Alert variant="warning"><TriangleAlert /><AlertTitle>{t("vpnServer.none.title")}</AlertTitle><AlertDescription>{t("vpnServer.none.text")}</AlertDescription></Alert>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <Button type="button" variant="outline" className="max-md:h-11" onClick={onVPS}>{t("vpnServer.none.useVps")}</Button>
                <TextButton onClick={ip.again} disabled={ip.checking}>{t("wan.checkAgain")}</TextButton>
            </div>
            <Small>
                {t("vpnServer.none.ask")}{" "}
                <TextButton onClick={() => update((a) => ({ vpnServer: { ...a.vpnServer, anyway: true } }))}>{t("vpnServer.none.anyway")}</TextButton>
            </Small>
        </div>
    )
}

function NotReached({ answer: a, ip, onPort }: FoundProps) {
    const { t } = useWords()
    const [guide, setGuide] = useState(false)
    return (
        <div className="flex flex-col gap-5">
            <Alert variant="warning">
                <TriangleAlert />
                <AlertTitle>{t("vpnServer.notReached.title")}</AlertTitle>
                <AlertDescription>
                    <WithIP say="notReached.text" ip={a.outside_address} port={ip.port} />
                    <span className="mt-2 flex flex-wrap gap-x-4">
                        <TextButton onClick={ip.again} disabled={ip.checking}>{t("wan.checkAgain")}</TextButton>
                        {guide ? null : <><TextButton onClick={() => setGuide(true)}>{t("vpnServer.notReached.see")}</TextButton><PickPort onClick={onPort} /></>}
                    </span>
                </AlertDescription>
            </Alert>
            <Reveal open={guide}><Guide answer={a} ip={ip} onPort={onPort} /></Reveal>
        </div>
    )
}

/** What the check of the home line found, and what is left to do about it. */
export function PublicIPPart({ ip, onVPS }: { ip: PublicIP; onVPS: () => void }) {
    const { answers, model: m } = useWizard()
    const { t } = useWords()
    const [asks, setAsks] = useState(false)
    const line = m.line("domestic")?.name ?? ""
    const { result: a, port } = ip
    const onPort = () => setAsks(true)
    const change = <TextButton aria-label={t("changeOf", { what: t("vpnServer.noPhone.portName") })} onClick={onPort}>{t("change")}</TextButton>

    const part = () => {
        if (!a) {
            return ip.failed ? (
                <ul>
                    <CheckRow
                        state="warn" title={t("vpnServer.check.failed", { line })} text={ip.reason ? <bdi>{ip.reason}</bdi> : t("vpnServer.check.failedText")}
                        end={<TextButton onClick={ip.again}>{t("wan.checkAgain")}</TextButton>}
                    />
                </ul>
            ) : <ul><CheckRow state="busy" title={t("vpnServer.why.checking", { line })} text={t("vpnServer.check.wait")} /></ul>
        }
        if (ip.none) return <NoPublicIP ip={ip} onVPS={onVPS} />
        if (ip.taken) return <Taken answer={a} ip={ip} onPort={onPort} />
        if (ip.guide) return <Guide answer={a} ip={ip} onPort={onPort} />
        if (a.result === "not_reached") return <NotReached answer={a} ip={ip} onPort={onPort} />
        const direct = a.result === "direct"
        return (
            <Rows on={a.result}>
                <CheckRow key="ip" state="ok" title={t("vpnServer.check.has", { line })} text={<WithIP say={direct ? "check.atRouter" : "check.atModem"} ip={a.outside_address} />} />
                {direct ? <CheckRow key="port" state="ok" title={t("vpnServer.check.noModem")} text={t("vpnServer.check.opensLater", { port })} end={change} />
                    : a.result === "reached" ? <CheckRow key="port" state="ok" title={t("vpnServer.check.open", { port })} text={t("vpnServer.check.openText")} end={change} />
                    : <CheckRow key="port" state="ok" title={t("vpnServer.check.canOpen", { port })} text={t("vpnServer.check.canOpenText")} end={change} />}
            </Rows>
        )
    }
    const now = !a ? (ip.failed ? "failed" : "checking") : ip.none ? "none" : ip.taken ? "taken" : ip.guide ? "guide" : a.result
    return (
        <>
            <div aria-live="polite"><Swap as="div" fit on={now}>{part()}</Swap></div>
            {asks && (
                <PortDialog
                    port={port} newCodes={hasPeople(answers.vpnServer)} onClose={() => setAsks(false)}
                    onSave={(next) => {
                        setAsks(false)
                        ip.pickPort(next)
                    }}
                />
            )}
        </>
    )
}
