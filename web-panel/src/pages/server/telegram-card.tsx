import { useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { CircleAlert, Link2 } from "lucide-react"
import { Alert, Button, Skeleton } from "@nasnet-community/ui"
import { Late, Reveal } from "@/components/motion"
import { DepInstallDialog } from "@/components/node/dep-install-dialog"
import { useConfirm } from "@/components/ui/confirm-dialog"
import { Switch } from "@/components/ui/switch"
import { useCoreInboundStatus, useCoreUserConfig, useCoreUsers, useNodeDeps, useNodeProtocols } from "@/lib/queries"
import type { Inbound, Node } from "@/lib/types"
import type { CoreInbound } from "@/lib/types/cores"
import { ChangeDialog } from "@/pages/setup/server/dialog"
import { CopyIcon, Fact, Facts, Mono, Small, TextButton } from "@/pages/setup/server/parts"
import { useCopy } from "@/pages/setup/server/use-copy"
import { freePort, TELEGRAM_PORTS } from "./connections"
import { PortProblem } from "./port-problem"
import type { usePortNotes } from "./ports"
import { Section } from "./section"
import { SWITCH } from "./touch"
import { useAddProxy, useMakeProxyLink, useSwitchProxy } from "./use-server"

const isTelegram = ({ core_type }: { core_type: string }) => core_type === "mtproto"

interface TelegramCardProps {
    node: Node
    inbounds: Inbound[] | undefined
    tunnels: CoreInbound[] | undefined
    failed: boolean
    retry: () => void
    ports: ReturnType<typeof usePortNotes>
}

export function TelegramCard({ node, inbounds, tunnels, failed, retry, ports }: TelegramCardProps) {
    const { t } = useTranslation("server")
    const title = useRef<HTMLHeadingElement>(null)
    const confirm = useConfirm()
    const proxies = tunnels?.filter((tunnel) => tunnel.protocol === "mtproto") ?? []
    const proxy = proxies[0] as CoreInbound | undefined
    const { data: protocols } = useNodeProtocols(node.id)
    const blocked = protocols?.find((p) => p.protocol === "mtproto")?.enabled === false
    const deps = useNodeDeps(node.id, node.is_online && !!tunnels)
    const missing = deps.data?.find(isTelegram)?.ready === false
    const flip = useSwitchProxy(node.id, ports.keep)
    const add = useAddProxy(node.id, ports.keep)
    const [step, setStep] = useState<"ask" | "install" | null>(null)
    const [tried, setTried] = useState<number[]>([])
    const port = freePort(TELEGRAM_PORTS, ["tcp"], inbounds ?? [], tunnels ?? [], tried) ?? TELEGRAM_PORTS[0]

    const on = !!proxy && !proxy.is_disabled && !blocked
    const note = proxy && on ? ports.noteFor({ tunnel_id: proxy.id }, proxy.port) : undefined
    const shown = flip.isPending ? !on : on

    const turnOn = () => {
        if (proxy) {
            setStep(null)
            flip.mutate({ proxy, on: true, blocked })
            return
        }
        setStep("ask")
        add.mutate({ port, blocked }, {
            onSuccess: () => setStep(null),
            // The usual reason is a port that another program holds.
            onError: (error) => { if (/port/i.test(error.message)) setTried((old) => [...old, port]) },
        })
    }
    const press = async () => {
        if (on) {
            if (await confirm({ title: t("telegram.offTitle"), description: t("telegram.offDesc"), confirmLabel: t("turnOff") })) {
                flip.mutate({ proxy, on: false, blocked })
            }
        } else if (proxy && !missing) {
            turnOn()
        } else {
            add.reset()
            setTried([])
            setStep("ask")
        }
    }
    const installed = async () => {
        const { data } = await deps.refetch()
        if (data?.find(isTelegram)?.ready) turnOn()
    }

    return (
        <Section
            id="server-telegram"
            title={t("telegram.title")}
            titleRef={title}
            end={tunnels ? <Switch className={SWITCH} checked={shown} disabled={flip.isPending || add.isPending || !node.is_online} onCheckedChange={() => void press()} aria-labelledby="server-telegram" /> : null}
        >
            <Small>{t("telegram.lead")}</Small>
            {!tunnels && !failed ? <Late className="mt-3"><Skeleton className="h-10" /></Late> : null}
            {!tunnels && failed ? (
                <p role="alert" className="mt-3 text-base">{t("telegram.failed")} <TextButton onClick={retry}>{t("tryAgain")}</TextButton></p>
            ) : null}
            <Reveal open={!!note} className="mt-3">
                {proxy && note ? <PortProblem target={{ tunnel_id: proxy.id }} note={note} keep={ports.keep} focusNext={() => title.current?.focus()} /> : null}
            </Reveal>
            <Reveal open={on} className="mt-2">{proxy ? <Proxy key={proxy.id} proxy={proxy} online={node.is_online} /> : null}</Reveal>
            {proxies.length > 1 ? <div className="mt-2"><Small>{t("telegram.more")}</Small></div> : null}
            {step === "ask" ? (
                <ChangeDialog
                    title={t("telegram.addTitle")}
                    desc={t(missing ? "telegram.addInstall" : "telegram.addDesc")}
                    save={t(tried.length ? "dialog.tryPort" : missing ? "telegram.install" : "telegram.on", { port })}
                    busy={add.isPending}
                    onSave={() => { if (!add.isPending) { if (missing) setStep("install"); else turnOn() } }}
                    onClose={() => { if (!add.isPending) setStep(null) }}
                >
                    <Reveal open={add.isError}>
                        <Alert variant="destructive" role="alert">
                            <CircleAlert />
                            <span className="[overflow-wrap:anywhere]">
                                <strong className="block">{t("toast.proxyOnFailed")}</strong>
                                <span dir="auto">{add.error?.message}</span>
                            </span>
                        </Alert>
                    </Reveal>
                    <Facts className="-my-3.5">
                        <Fact label={t("fact.port")} value={<Mono>{proxy?.port ?? port}</Mono>} detail="TCP" />
                    </Facts>
                </ChangeDialog>
            ) : null}
            {step === "install" ? (
                <DepInstallDialog
                    open
                    nodeId={node.id}
                    cores={["mtproto"]}
                    onOpenChange={(open) => { if (!open) setStep(null) }}
                    onComplete={() => void installed()}
                />
            ) : null}
        </Section>
    )
}

/** Its port, whether it runs, and the one link everybody can use. */
function Proxy({ proxy, online }: { proxy: CoreInbound; online: boolean }) {
    const { t } = useTranslation("server")
    const [copied, copy] = useCopy()
    const make = useMakeProxyLink()
    const { data: status } = useCoreInboundStatus(proxy.id, online)
    const users = useCoreUsers(proxy.id)
    // A person's own link stays theirs; this one belongs to nobody.
    const shared = users.data?.find((user) => user.enabled && !user.subscription_id)
    // Fetched before the press: Safari only copies right after a click.
    const config = useCoreUserConfig(shared?.id, undefined, !!shared)
    const link = config.data?.content.split("\n").find(Boolean)

    const problem = status && !status.running ? { level: "reject" as const, text: status.detail || t("telegram.notRunningSub") } : undefined
    return (
        <>
            <Facts>
                <Fact label={t("fact.port")} value={<Mono>{proxy.port}</Mono>} />
                {status ? <Fact label={t("fact.state")} value={t(status.running ? "telegram.running" : "telegram.notRunning")} problem={problem} /> : null}
            </Facts>
            <div className="mt-2">
                {users.data && !shared ? (
                    <Button variant="outline" className="max-md:h-11" loading={make.isPending} onClick={() => make.mutate(proxy.id)}><Link2 /> {t("telegram.makeLink")}</Button>
                ) : config.isError || users.isError ? (
                    <p className="text-sm">{t("telegram.noLink")} <TextButton onClick={() => void (users.isError ? users.refetch() : config.refetch())}>{t("tryAgain")}</TextButton></p>
                ) : (
                    <Button variant="outline" className="max-md:h-11" disabled={!link} onClick={() => { if (link) void copy(link, t("toast.linkCopied")) }}><CopyIcon copied={copied} /> {t("telegram.copy")}</Button>
                )}
            </div>
            {link && config.data?.address_missing ? <div className="mt-2"><Small>{t("telegram.addressMissing")}</Small></div> : null}
        </>
    )
}
