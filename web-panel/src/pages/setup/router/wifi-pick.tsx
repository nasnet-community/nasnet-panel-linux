import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react"
import { Button, Spinner, cn } from "@nasnet-community/ui"
import { Reveal, Rows, Swap } from "@/components/motion"
import { panelSays } from "@/lib/panel-says"
import { useSetupWifiJoin, useSetupWifiScan } from "@/lib/queries"
import { toast } from "@/lib/toast"
import type { SetupWifiNetwork } from "@/lib/types/setup"
import { Dot, chosenRow } from "../choice"
import type { Line } from "./model"
import { ErrorText, FieldWithButton, TextButton, choiceRow } from "./parts"
import { useWizard } from "./wizard-context"
import { online, useWords } from "./words"

/** The networks around, for a line that comes in without a cable. */
export function WifiPick({ line, card }: { line: Line; card: number }) {
    const { answers, secrets, update, setSecret, detection } = useWizard()
    const { t } = useWords(detection.running)
    const id = useId()
    const scan = useSetupWifiScan()
    const join = useSetupWifiJoin()
    const [asking, setAsking] = useState<string | null>(null)
    const [password, setPassword] = useState("")
    const [failed, setFailed] = useState<{ ssid: string; text: string } | null>(null)
    const field = useRef<HTMLInputElement>(null)

    const { mutate: look } = scan
    useEffect(() => look(card), [look, card])
    useEffect(() => { if (asking) field.current?.focus() }, [asking])

    const picked = answers[line.id].join
    const joined = picked && line.port?.cable
    const missing = line.problem === "wifiPassword"

    const found = scan.data ?? []
    const networks: SetupWifiNetwork[] = [...found].sort((a, b) => Number(b.starlink_like) - Number(a.starlink_like))
    if (picked && !networks.some((n) => n.ssid === picked.ssid)) {
        networks.unshift({ ssid: picked.ssid, signal: "ok", secure: picked.secure, starlink_like: false })
    }

    const connect = async (n: SetupWifiNetwork, psk: string) => {
        if (join.isPending) return
        setFailed(null)
        try {
            await join.mutateAsync({ interface_id: card, ssid: n.ssid, psk })
            setSecret(line.id, psk)
            update((a) => ({ [line.id]: { ...a[line.id], via: "wifi", port: card, join: { ssid: n.ssid, secure: n.secure } } }))
            setAsking(null)
            setPassword("")
            toast.success(t("wifiPick.joinedToast", { name: n.ssid }))
        } catch (e) {
            setFailed({ ssid: n.ssid, text: e instanceof Error ? panelSays(e.message) : "" })
        }
    }

    const press = (n: SetupWifiNetwork) => {
        if (join.isPending) return
        setFailed(null)
        if (n.secure) {
            setPassword("")
            setAsking(asking === n.ssid ? null : n.ssid)
        } else void connect(n, "")
    }

    const state = (n: SetupWifiNetwork) => {
        if (join.isPending && join.variables?.ssid === n.ssid) return t("wifiPick.joining")
        if (picked?.ssid === n.ssid) {
            if (missing) return t("wifiPick.passwordAgain")
            if (!joined) return secrets[line.id] || !n.secure || answers[line.id].knownWifi === n.ssid ? t("wifiPick.joinsLater") : t("wifiPick.needsPassword")
            if (line.port?.dish) return t("wifiPick.dish")
            if (online(line.port)) return t("wifiPick.works")
            return detection.running ? t("wifiPick.checking") : t("wifiPick.noInternet")
        }
        return n.secure ? t("wifiPick.needsPassword") : t("wifiPick.open")
    }

    return (
        <div className="flex flex-col gap-3">
            <div className="flex items-baseline justify-between gap-3">
                <p id={`${id}-title`} className="text-sm font-medium">{t("wifiPick.title")}</p>
                <TextButton onClick={() => look(card)} disabled={scan.isPending || join.isPending}>{t("wifiPick.again")}</TextButton>
            </div>
            <Swap as="div" fit on={networks.length > 0 ? "list" : scan.status}>
            {scan.isPending && networks.length === 0 && (
                <p role="status" className="flex items-center gap-2 text-sm text-text-secondary"><Spinner size="sm" />{t("wifiPick.searching")}</p>
            )}
            {scan.isError && <ErrorText className="not-last:mb-3">{t("wifiPick.searchFailed")} {panelSays(scan.error.message)}</ErrorText>}
            {scan.isSuccess && networks.length === 0 && <p role="status" className="text-sm text-text-secondary">{t("wifiPick.none")}</p>}
            {networks.length > 0 && (
                <Rows on={networks.map((n) => n.ssid).join("\n")} aria-labelledby={`${id}-title`} className="max-h-[296px] overflow-y-auto rounded-lg border border-border">
                    {networks.map((n) => {
                        const on = picked?.ssid === n.ssid
                        const open = asking === n.ssid || (on && missing)
                        const error = failed?.ssid === n.ssid ? failed.text : null
                        const enter = (e: KeyboardEvent) => {
                            if (e.key !== "Enter") return
                            e.preventDefault()
                            if (password) void connect(n, password)
                        }
                        return (
                            <li key={n.ssid} className={cn("relative border-border not-first:border-t", chosenRow(on))}>
                                <button
                                    type="button" aria-pressed={on} aria-expanded={n.secure ? open : undefined} onClick={() => press(n)}
                                    className={cn(choiceRow, "bg-transparent px-3.5 py-2.5 focus-visible:ring-[3px] focus-visible:ring-ring/40 focus-visible:ring-inset")}
                                >
                                    <Dot on={on} />
                                    <span className="truncate font-semibold"><bdi>{n.ssid}</bdi></span>
                                    <span className="pt-0.5 text-sm text-muted-foreground">{on && !found.some((x) => x.ssid === n.ssid) ? "" : t(`wifiPick.${n.signal}`)}</span>
                                    <span className="col-span-2 col-start-2 text-sm text-text-secondary">{state(n)}</span>
                                </button>
                                <Reveal open={open}>
                                    <div className="flex items-start gap-2 ps-[46px] pe-3.5 pb-3">
                                        <div className="min-w-0 flex-1">
                                            <FieldWithButton
                                                ref={field} type="text" autoComplete="off" aria-label={t("wifiPick.passwordFor", { name: n.ssid })}
                                                className="h-9 pe-3 max-md:h-11" value={password} onChange={(e) => setPassword(e.target.value)} onKeyDown={enter}
                                                aria-invalid={error !== null || undefined} aria-describedby={error !== null ? `${id}-error` : undefined}
                                                button={null}
                                            />
                                        </div>
                                        <Button className="max-md:h-11" onClick={() => void connect(n, password)} disabled={!password} loading={join.isPending}>{t("wifiPick.join")}</Button>
                                    </div>
                                </Reveal>
                                <Reveal open={error !== null}><ErrorText id={`${id}-error`} className="ps-[46px] pe-3.5 pb-3">{t("wifiPick.failed")} {error}</ErrorText></Reveal>
                            </li>
                        )
                    })}
                </Rows>
            )}
            </Swap>
        </div>
    )
}
