import { useEffect, useEffectEvent, useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { ChevronRight, CircleAlert, Download, Share2 } from "lucide-react"
import { QRCodeSVG } from "qrcode.react"
import { Alert, Button, useIsMobile } from "@nasnet-community/ui"
import { Reveal } from "@/components/motion"
import { intlLocale } from "@/i18n/format"
import { ApiError } from "@/lib/api"
import { appsFor, detectPlatform, wireguardSettings, type ClientApp } from "@/lib/client-apps"
import { commandIn, panelSays } from "@/lib/panel-says"
import { useFirstConnection } from "@/lib/queries"
import { toast } from "@/lib/toast"
import type { FirstConnection, ServerRunResult } from "@/lib/types/setup"
import { useSubscriptionsStore } from "@/store/subscriptions-store"
import { setupGotThrough } from "../finish"
import { CodeGone } from "./code-gone"
import { Grow, Screen } from "./frame"
import { CheckList, CheckRow, Command, CopyIcon, RecordTable, Small, TextButton } from "./parts"
import { PROTOCOLS } from "./steps"
import { size } from "./size"
import type { StepProps } from "./step-props"
import { useCopy } from "./use-copy"

const PATIENCE_SECONDS = 120
// What the server calls somebody without a name.
const NAMELESS = "My phone"

interface PhoneProps extends Pick<StepProps, "go" | "leave" | "update"> {
    result: ServerRunResult
    /** Nobody gave a name, so it's the reader's own phone. */
    own: boolean
    name: string
    address: string
    lost: boolean
}

/** Waiting for the first phone: the code, then connected or not. */
export function PhoneSteps({ step, answers, update, run, go, leave }: StepProps) {
    const { t } = useTranslation("setupServer")
    const result = run?.result
    const first = useFirstConnection(result?.subscription_id)
    // Seconds that had passed when the code was last put up.
    const [since, setSince] = useState(0)
    const { data } = first
    // The last word before somebody got in: that page stays as it is until it leaves.
    const [before, setBefore] = useState<FirstConnection>()
    if (data && !data.connected && data !== before) setBefore(data)

    const follow = useEffectEvent(() => {
        if (!data) return
        if (data.connected) {
            if (step === "connected") return
            // Only worth a celebration for somebody who waited for it.
            if (before) setupGotThrough()
            go("connected", { replace: true })
        } else if (step === "connected") {
            go("scan", { replace: true })
        } else if (step === "scan" && data.seconds_waiting - since >= PATIENCE_SECONDS) {
            go("no-connection", { replace: true })
        }
    })
    useEffect(() => follow(), [data, step])

    if (!result || (first.error instanceof ApiError && first.error.status === 404)) return <CodeGone leave={leave} />

    const own = !result.name || result.name === NAMELESS
    const props: PhoneProps = {
        result, go, leave, update, own,
        name: own ? t("myPhone") : result.name,
        address: answers.kind === "domain" ? answers.domain : answers.ip,
        lost: first.isError,
    }
    if (step === "connected" && data?.connected) return <Connected {...props} first={data} />
    if (step === "no-connection") {
        const show = () => { setSince(data?.seconds_waiting ?? 0); go("scan") }
        return <NoConnection {...props} first={before ?? data} check={first.refetch} show={show} />
    }
    return detectPlatform() === "desktop" ? <Scan {...props} /> : <OnThisPhone {...props} />
}

// ── The code ─────────────────────────────────────────────────────────────

/** What the app reads: the link, or for WireGuard its settings. */
function useCode({ result, name }: PhoneProps) {
    const { t } = useTranslation("setupServer")
    const [copied, copy] = useCopy()
    const settings = result.type === "wireguard" ? wireguardSettings(result.link) : null
    const code = settings ?? result.link
    return {
        code,
        isFile: !!settings,
        copied,
        copyText: t(settings ? "scan.copyText" : "scan.copyLink"),
        copy: () => void copy(code, t(settings ? "scan.copiedText" : "scan.copiedLink")),
        save: () => {
            // The app takes the tunnel's name from the file: short, plain letters only.
            const file = name.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 15) || "nasnet"
            const url = URL.createObjectURL(new Blob([code], { type: "application/octet-stream" }))
            const a = document.createElement("a")
            a.href = url
            a.download = `${file}.conf`
            a.click()
            URL.revokeObjectURL(url)
            toast.success(t("scan.savedFile"))
        },
    }
}

function QrCode({ value, label, size }: { value: string; label: string; size: number }) {
    return <QRCodeSVG value={value} size={size} level="L" bgColor="#ffffff" fgColor="#0f172a" role="img" aria-label={label} />
}

function useLater({ leave, name }: PhoneProps) {
    const { t } = useTranslation("setupServer")
    return () => {
        toast.success(t("scan.laterToast"), { description: t("scan.laterToastDetail", { name }) })
        leave("/dashboard")
    }
}

function AppLinks({ apps }: { apps: ClientApp[] }) {
    const { t } = useTranslation("setupServer")
    return apps.map((app, i) => (
        <span key={app.name}>
            {i ? ` ${t("scan.or")} ` : null}
            <a
                href={app.url}
                target="_blank"
                rel="noreferrer"
                className="rounded-sm font-medium text-foreground underline decoration-border-strong underline-offset-4 outline-none hover:decoration-foreground focus-visible:ring-[3px] focus-visible:ring-ring/30"
            >
                <bdi>{app.name}</bdi>
            </a>
        </span>
    ))
}

/** Said while the panel doesn't answer; the page keeps asking. */
function Lost({ lost }: { lost: boolean }) {
    const { t } = useTranslation("setupServer")
    return <div role="status"><Reveal open={lost} className="pb-3"><Small>{t("lost")}</Small></Reveal></div>
}

/** What the setup couldn't test. The code may well work, so this only says it. */
function Untested({ text }: { text?: string }) {
    const { t } = useTranslation("setupServer")
    if (!text) return null
    const command = commandIn(text)
    return (
        <Alert variant="warning">
            <CircleAlert />
            <div className="min-w-0">
                <span dir="auto">{command ? t("verdict.firewall_unreadable") : panelSays(text)}</span>
                {command ? <Command className="mt-2.5">{command}</Command> : null}
            </div>
        </Alert>
    )
}

function NumberedStep({ n, title, children }: { n: number; title: string; children: ReactNode }) {
    return (
        <li className="grid grid-cols-[20px_minmax(0,1fr)] gap-x-2 border-border-subtle py-3.5 first:pt-0 not-first:border-t">
            <span aria-hidden className="text-base leading-5 text-muted-foreground tabular-nums">{n}</span>
            <div>
                <p className="text-base leading-5 font-semibold">{title}</p>
                {children}
            </div>
        </li>
    )
}

function Scan(props: PhoneProps) {
    const { t } = useTranslation("setupServer")
    const { result, own, name, address, go, lost } = props
    const later = useLater(props)
    const { code, isFile, copy, copied, copyText, save } = useCode(props)
    const apps = appsFor(result.type)
    const box = useIsMobile() ? 280 : 345
    return (
        <Screen
            title={t(own ? "scan.titleOwn" : "scan.title", { name })}
            lead={t(own ? "scan.leadOwn" : "scan.lead", { name })}
            foot={
                <>
                    <Button variant="outline" onClick={later}>{t("scan.later")}</Button>
                    <Grow />
                    <TextButton className="max-md:my-0 max-md:flex-1" onClick={() => go("no-connection")}>{t("scan.not")}</TextButton>
                </>
            }
            drawing={{
                address: address || undefined,
                internet: { state: "live" },
                slot: {
                    // The tunnel is the same one before and after the code.
                    id: "first",
                    width: box,
                    height: box,
                    label: name,
                    detail: t("scan.waiting"),
                    state: "checking",
                    node: (
                        <div className="flex size-full items-center justify-center rounded-[20px] border-[1.5px] border-border-strong bg-white shadow-md">
                            <QrCode value={code} size={box - 40} label={t(own ? "scan.qrOwn" : "scan.qr", { name })} />
                        </div>
                    ),
                },
                title: t("scan.drawing", { name }),
            }}
        >
            <Untested text={result.warning} />
            <ol>
                <NumberedStep n={1} title={t("scan.getApp")}>
                    <dl className="mt-1.5 flex flex-col gap-1 text-sm max-md:gap-3">
                        {(["android", "ios", "desktop"] as const).map((system) => (
                            <div key={system} className="grid grid-cols-[88px_minmax(0,1fr)] gap-2">
                                <dt className="text-muted-foreground">{t(`scan.${system}`)}</dt>
                                <dd><AppLinks apps={apps[system]} /></dd>
                            </div>
                        ))}
                    </dl>
                </NumberedStep>
                <NumberedStep n={2} title={t("scan.scan")}>
                    <Small>{t(isFile ? "scan.scanSubFile" : "scan.scanSub")}</Small>
                    <div className="mt-2.5 flex flex-wrap gap-2 max-md:[&_button]:h-11">
                        {isFile ? <Button variant="outline" onClick={save}><Download /> {t("scan.saveFile")}</Button> : null}
                        <Button variant="outline" onClick={copy}><CopyIcon copied={copied} /> {copyText}</Button>
                    </div>
                </NumberedStep>
                <NumberedStep n={3} title={t("scan.connect")}>
                    <Small>{t("scan.connectSub")}</Small>
                </NumberedStep>
            </ol>
            <Lost lost={lost} />
        </Screen>
    )
}

/** On a phone: it can't scan its own screen, so an app opens the code. */
function OnThisPhone(props: PhoneProps) {
    const { t } = useTranslation("setupServer")
    const { result, own, name, address, lost } = props
    const later = useLater(props)
    const { code, isFile, copy, copied, copyText, save } = useCode(props)
    const system = detectPlatform() === "ios" ? "ios" : "android"
    const [app] = appsFor(result.type)[system]
    const canShare = typeof navigator.share === "function"

    const share = async () => {
        try {
            await navigator.share({ text: code })
        } catch (error) {
            // Closing the share sheet is not a failure.
            if (!(error instanceof DOMException && error.name === "AbortError")) toast.error(t("scan.shareFailed"))
        }
    }

    return (
        <Screen
            title={t("scan.phoneTitle")}
            lead={t("scan.phoneLead")}
            foot={<Button variant="ghost" onClick={later}>{t("scan.later")}</Button>}
            drawing={{
                address: address || undefined,
                internet: null,
                connections: [{ id: "new", name: t(`type.${result.type}`) }],
                people: [{ id: "first", name, detail: t("person.notYet"), state: "checking" }],
                title: t("scan.drawingPhone"),
            }}
        >
            <Untested text={result.warning} />
            <div className="flex items-center justify-between gap-3">
                <div>
                    <p className="text-base font-semibold">{app.name}</p>
                    <p className="text-sm text-text-secondary">{t(system === "ios" ? "scan.freeIos" : "scan.freeAndroid")}</p>
                </div>
                <Button asChild variant="outline" size="lg">
                    <a href={app.url} target="_blank" rel="noreferrer">{t("scan.getTheApp")}</a>
                </Button>
            </div>
            <div className="grid grid-cols-2 gap-2">
                {app.open ? (
                    <Button asChild size="lg" className="col-span-2"><a href={app.open(result.link)}>{t("scan.open", { app: app.name })}</a></Button>
                ) : null}
                {isFile ? <Button size="lg" className="col-span-2" onClick={save}><Download /> {t("scan.saveFile")}</Button> : null}
                <Button variant="outline" size="lg" className={canShare ? undefined : "col-span-2"} onClick={copy}><CopyIcon copied={copied} /> {copyText}</Button>
                {canShare ? <Button variant="outline" size="lg" onClick={() => void share()}><Share2 /> {t("scan.share")}</Button> : null}
            </div>
            <div className="border-t border-border-subtle pt-5">
                <Lost lost={lost} />
                <p className="text-base font-semibold">{t("scan.another")}</p>
                <Small>{t("scan.anotherSub")}</Small>
                <div className="mt-3.5 flex justify-center">
                    <div className="rounded-xl border border-border bg-white p-4">
                        <QrCode value={code} size={244} label={t(own ? "scan.qrOwn" : "scan.qr", { name })} />
                    </div>
                </div>
            </div>
        </Screen>
    )
}

// ── Connected ────────────────────────────────────────────────────────────

function Connected({ result, own, name, address, leave, first }: PhoneProps & { first: FirstConnection }) {
    const { t } = useTranslation("setupServer")
    const openPersonDialog = useSubscriptionsStore((s) => s.openCreateManualDialog)
    const phone = detectPlatform() !== "desktop"
    const type = t(`type.${result.type}`)
    const { bytes } = first

    let title = t("connected.title", { name })
    if (own) title = t(phone ? "connected.titleThis" : "connected.titleOwn")
    const at = first.at ? new Date(first.at).toLocaleTimeString(intlLocale(), { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }) : undefined

    return (
        <Screen
            title={title}
            lead={t("connected.lead")}
            onSubmit={() => leave("/dashboard")}
            foot={<><Grow /><Button type="submit">{t("connected.dashboard")}</Button></>}
            drawing={{
                busy: true,
                address: address || undefined,
                internet: { state: "live" },
                connections: [{ id: "new", name: type }],
                people: [{ id: "first", name, detail: t("connected.justNow"), state: "live" }],
                title: t("connected.drawing", { name }),
            }}
        >
            <div>
                <CheckList aria-live="polite">
                    <CheckRow state="ok" title={t("connected.port", { port: result.port })} sub={t("connected.portSub")} />
                    {phone ? null : <CheckRow state="ok" title={t("connected.phone")} sub={t("connected.phoneSub", { type })} end={at} />}
                    {bytes > 0 ? (
                        <CheckRow state="ok" title={t("connected.sites")} sub={t("connected.sitesSub", { amount: size(bytes) })} />
                    ) : (
                        <CheckRow state="busy" title={t("connected.sitesWait")} sub={t("connected.sitesWaitSub")} />
                    )}
                </CheckList>
                <button
                    type="button"
                    onClick={() => { openPersonDialog(); leave("/subscriptions") }}
                    className="grid w-full cursor-pointer grid-cols-[minmax(0,1fr)_16px] items-center gap-3 border-t border-border-subtle py-3.5 text-start outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
                >
                    <span>
                        <span className="block text-base leading-5 font-semibold">{t("connected.another")}</span>
                        <span className="block text-sm text-text-secondary">{t("connected.anotherSub")}</span>
                    </span>
                    <ChevronRight aria-hidden className="size-4 text-muted-foreground rtl:-scale-x-100" />
                </button>
            </div>
        </Screen>
    )
}

// ── No connection ────────────────────────────────────────────────────────

interface NoConnectionProps extends PhoneProps {
    first: FirstConnection | undefined
    check: () => Promise<{ data?: FirstConnection; isError: boolean }>
    show: () => void
}

function NoConnection({ result, own, name, address, update, go, first, check, show, lost }: NoConnectionProps) {
    const { t } = useTranslation("setupServer")
    const [asking, setAsking] = useState(false)
    const { port } = result
    const packets = first?.packets ?? -1
    // Packets without anyone getting in mean the code; none at all mean a firewall in front.
    let cause: "nothing" | "wrong" | "unknown" = "unknown"
    if (packets === 0) cause = "nothing"
    else if (packets > 0) cause = "wrong"
    const minutes = Math.floor((first?.seconds_waiting ?? 0) / 60)
    let lead = t("noConnection.wrong", { port })
    if (cause !== "wrong") lead = minutes ? t(`noConnection.${cause}`, { port, count: minutes }) : t(`noConnection.${cause}Yet`, { port })

    const again = async () => {
        setAsking(true)
        const { data, isError } = await check()
        setAsking(false)
        if (isError) toast.error(t("lost"))
        else if (!data?.connected) toast.info(t("noConnection.stillNot"))
    }
    const otherType = () => {
        update({ run: "", port: 0 })
        go("review", { change: "connection" })
    }
    const protocols = PROTOCOLS[result.type]
    const showButton = <Button variant={cause === "wrong" ? undefined : "outline"} type={cause === "wrong" ? "submit" : "button"} onClick={cause === "wrong" ? undefined : show}>{t("noConnection.show")}</Button>
    const checkButton = <Button variant={cause === "wrong" ? "outline" : undefined} type={cause === "wrong" ? "button" : "submit"} loading={asking} onClick={cause === "wrong" ? () => void again() : undefined}>{t("noConnection.again")}</Button>

    return (
        <Screen
            title={t(own ? "noConnection.titleOwn" : "noConnection.title", { name })}
            lead={lead}
            onSubmit={cause === "wrong" ? show : () => void again()}
            foot={cause === "wrong" ? <>{checkButton}<Grow />{showButton}</> : <>{showButton}<Grow />{checkButton}</>}
            drawing={{
                address: address || undefined,
                internet: { state: "live" },
                connections: [{ id: "new", name: t(`type.${result.type}`) }],
                block: cause === "nothing" ? { kind: "firewall", label: t("noConnection.firewall"), detail: t("noConnection.closed") } : undefined,
                people: [{ id: "first", name, detail: t("noConnection.hasnt"), state: "down" }],
                title: t(({ nothing: "noConnection.drawingClosed", wrong: "noConnection.drawingWrong", unknown: "noConnection.title" } as const)[cause], { name }),
            }}
        >
            <Untested text={result.warning} />
            <Reveal open={cause !== "wrong"} className="flex flex-col gap-3">
                <p className="text-base font-semibold">{t("noConnection.allow")}</p>
                <RecordTable
                    rows={[
                        { label: t("noConnection.direction"), value: t("noConnection.incoming"), plain: true },
                        { label: t("noConnection.protocol"), value: protocols.length > 1 ? t("noConnection.both") : protocols[0], plain: protocols.length > 1 },
                        { label: t("noConnection.port"), value: String(port), main: true, copy: true },
                        { label: t("noConnection.from"), value: t("noConnection.anywhere"), plain: true },
                    ]}
                />
                <Small>{t("noConnection.look")}</Small>
            </Reveal>
            <Reveal open={cause !== "nothing"}>
                <p className="text-base font-semibold">{t("noConnection.code")}</p>
                <ol className="mt-1.5 list-decimal ps-5 text-sm text-text-secondary marker:text-muted-foreground [&>li]:py-0.5">
                    <li>{t("noConnection.code1")}</li>
                    <li>{t("noConnection.code2")}</li>
                    <li>{t("noConnection.code3")}</li>
                </ol>
            </Reveal>
            <div>
                <Small>
                    {t(cause === "nothing" ? "noConnection.open" : "noConnection.codeStill")}{" "}
                    <TextButton onClick={otherType}>{t("noConnection.otherType")}</TextButton>
                </Small>
                <Lost lost={lost} />
            </div>
        </Screen>
    )
}
