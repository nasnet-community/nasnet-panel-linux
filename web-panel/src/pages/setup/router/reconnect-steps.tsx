import type { ReactNode } from "react"
import { Clock } from "lucide-react"
import { Button } from "@nasnet-community/ui"
import { QRCode } from "@nasnet-community/ui/qr"
import { Drain, Swap } from "@/components/motion"
import { useIsMobile } from "@/hooks/use-is-mobile"
import type { Answers, Secrets } from "./answers"
import { keepUrl, type Handover } from "./handover"
import type { Model } from "./model"
import { CopyField, ErrorText, Mono, PortNames } from "./parts"
import { WINDOW_SECONDS, clockText } from "./use-clock"
import { useWords } from "./words"

/** How long is left before everything goes back. */
export function GoesBack({ left }: { left: number }) {
    const { t } = useWords()
    const over = left <= 0
    return (
        <div className="border-b border-border pb-5">
            <p className="flex items-center gap-2 font-semibold text-warning-text tabular-nums" role="timer">
                <Clock className="size-4" aria-hidden />
                {over ? t("reconnect.goingBack") : t("reconnect.left", { time: clockText(left) })}
            </p>
            <div aria-hidden className="my-2 h-1 overflow-hidden rounded-full bg-surface-3">
                <Drain left={left} total={WINDOW_SECONDS} />
            </div>
            <Swap as="div" fit on={over} className="text-sm leading-[1.125rem] text-text-secondary"><p>{over ? t("reconnect.overText") : t("reconnect.leftText")}</p></Swap>
        </div>
    )
}

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
    return (
        <li className="grid grid-cols-[28px_minmax(0,1fr)] gap-x-3">
            <span aria-hidden className="flex size-7 items-center justify-center rounded-full bg-primary text-sm font-semibold text-primary-foreground">{n}</span>
            <div className="min-w-0">
                <h2 className="text-lg leading-7 font-semibold">{title}</h2>
                <div className="flex flex-col gap-3">{children}</div>
            </div>
        </li>
    )
}

const Text = ({ children }: { children: ReactNode }) => <p className="text-sm text-pretty text-text-secondary">{children}</p>

/** Join the new home network, then open the new address. */
export function ReconnectSteps({ handover, model: m, answers, secrets }: { handover: Handover; model: Model; answers: Answers; secrets: Secrets }) {
    const { t } = useWords()
    const phone = useIsMobile()
    const ports = m.home.ports.map((p) => p.if_name)
    const name = m.wifi?.ssid ?? ""
    // This computer hangs on a home port already: only its address is old.
    const wired = m.home.ports.some((p) => p.you)
    const url = handover.urls[0] ?? ""
    return (
        <ol className="flex flex-col gap-5">
            <Step n={1} title={name ? t("reconnect.join", { name }) : t("reconnect.plug")}>
                {wired && !phone && <Text>{t("reconnect.wired")}</Text>}
                {name && phone && <Text>{t("reconnect.joinPhone")}</Text>}
                {name && !phone && <Text>{ports.length > 0 ? <>{t("reconnect.joinOrPlug")} <PortNames names={ports} kind="or" />.</> : t("reconnect.joinOnly")}</Text>}
                {!name && <Text>{t("reconnect.plugText")} <PortNames names={ports} kind="or" />.</Text>}
                {name && (secrets.psk
                    ? <CopyField label={t("reconnect.password")} value={secrets.psk} copyLabel={t("copy.password")} />
                    : <Text>{answers.wifi.known ? t("reconnect.passwordKept") : t("reconnect.passwordGone")}</Text>)}
            </Step>
            <Step n={2} title={t("reconnect.open")}>
                {url ? (
                    <>
                        <Text>{t("reconnect.certificate")}</Text>
                        <CopyField label={t("reconnect.address")} value={keepUrl(url, handover.token)} copyLabel={t("copy.address")} />
                        {!handover.token && <ErrorText>{t("reconnect.noToken")}</ErrorText>}
                        <div className="mt-1 grid items-center gap-4 md:grid-cols-[auto_minmax(0,1fr)]">
                            <div className="w-fit max-md:hidden"><QRCode value={keepUrl(url, handover.token)} size={108} /></div>
                            <div className="flex flex-col items-start gap-3 max-md:items-stretch">
                                <Button asChild className="max-md:h-11"><a href={keepUrl(url, handover.token)}>{t("reconnect.open")}</a></Button>
                                <div className="max-md:hidden"><Text>{name ? t("reconnect.scan", { name }) : t("reconnect.scanWired")}</Text></div>
                            </div>
                        </div>
                    </>
                ) : (
                    <Text>{t("reconnect.noAddress")} <Mono>{m.home.address.split("/")[0]}</Mono></Text>
                )}
            </Step>
        </ol>
    )
}
