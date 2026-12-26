import { useState } from "react"
import { Link } from "react-router"
import { useTranslation } from "react-i18next"
import { QRCodeSVG } from "qrcode.react"
import { TriangleAlert, Wifi, WifiOff } from "lucide-react"
import { Swap } from "@/components/motion"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { useWifiForm } from "@/components/network/use-wifi-form"
import { homeWifiOff } from "@/components/network/wifi-changes"
import { WifiFields } from "@/components/network/wifi-fields"
import { ChangeDialog } from "@/components/router/change-flow"
import { Segment, TEXT_ACTION } from "@/components/router/parts"
import type { Change } from "@/components/router/use-armed-change"
import { useWifiPassword } from "@/lib/queries/use-network"
import { bandLabel, homeState, homeTrouble, homeTwin, joinCode } from "@/lib/wifi"
import type { PanelMode } from "@/lib/types/setup"
import type { NetworkInterfaceView, RadioView } from "@/lib/types/network"

interface Props {
    radio: RadioView
    /** Every card: a second one can have the other band. */
    radios: RadioView[]
    interfaces: NetworkInterfaceView[]
    /** Without a home network there is nothing to join. */
    homeOn: boolean
    devices?: number
    mode: PanelMode
}

/** The home Wi-Fi: on or off, its name and password, and a code to join it. */
export function WifiHomeCard({ radio, radios, interfaces, homeOn, devices, mode }: Props) {
    const { t } = useTranslation("router")
    const made = radio.mode === "ap" && !!radio.config?.ssid
    // on is what somebody chose, is what the router really does
    const on = made && !!radio.config?.enabled
    const is = made ? homeState(radios) : "off"
    const trouble = made ? homeTrouble(radios) : []
    const gone = !radio.phy
    const twin = homeTwin(radios, radio)
    const password = useWifiPassword(radio.key, made)
    // Two names are two codes, and the second password is asked for only with its code
    const pair = twin ? [radio, twin].sort((a, b) => a.config!.band.localeCompare(b.config!.band)) : []
    const [picked, setPicked] = useState(radio.key)
    const shown = pair.find((r) => r.key === picked) ?? radio
    const second = useWifiPassword(twin?.key, shown === twin)
    const secret = shown === twin ? second : password
    const shows = twin ? shown.live.state : is
    const code = shows === "on" || shows === "unknown" ? secret.data : undefined
    const form = useWifiForm(radio, { interfaces, twin })
    const [change, setChange] = useState<Change | null>(null)

    const save = () => {
        const next = form.change()
        if (next) setChange(next)
    }

    return (
        <section aria-labelledby="wifi-is" className="grid overflow-hidden rounded-xl border border-border bg-surface shadow-sm lg:grid-cols-[minmax(0,1fr)_440px]">
            <form noValidate className="grid content-start gap-6 p-4 md:p-8" onSubmit={(e) => { e.preventDefault(); save() }}>
                <div className="flex items-center justify-between gap-4">
                    <Swap as="div" fit on={is}>
                        <h2 id="wifi-is" className="text-[26px] leading-[34px] font-semibold tracking-tight">{t(`wifi.${is}`)}</h2>
                        {is !== "failed" && (
                            <p className="mt-1 text-text-secondary">
                                {!homeOn ? <>{t("wifi.needsHome")} <Link to="/lan" className={TEXT_ACTION}>{t("wifi.openLan")}</Link></>
                                    : is === "on" ? devices !== undefined && t("wifi.devices", { count: devices })
                                        : is === "off" ? t(made ? "wifi.offLead" : "wifi.newLead")
                                            : t(`wifi.${is}Lead`)}
                            </p>
                        )}
                    </Swap>
                    {made && <Switch checked={on} disabled={!homeOn && !on} aria-label={t("wifi.title")} onCheckedChange={(next) => (next ? save() : setChange(homeWifiOff(form.added)))} />}
                </div>
                {trouble.length > 0 && (
                    <Alert variant="warning">
                        <TriangleAlert className="h-4 w-4" />
                        <AlertDescription>{trouble.map((why) => <p key={why}>{why}</p>)}</AlertDescription>
                    </Alert>
                )}
                <WifiFields radio={radio} draft={form.draft} password={password.data?.psk} errors={form.errors} full={mode === "advanced" && !gone} disabled={!homeOn || gone} onChange={form.patch} />
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                    <Button type="submit" className="max-md:h-11" disabled={!homeOn || gone || (on && !form.dirty)}>{t(on ? "line.save" : "wifi.turnOn")}</Button>
                    {on && <p className="text-sm text-text-secondary">{t("wifi.saveHint")}</p>}
                </div>
            </form>
            <div className="grid content-center justify-items-center gap-5 border-border bg-surface-alt p-6 text-center max-lg:border-t lg:border-s">
                {twin && on && <Segment label={t("wifi.codeOf")} value={shown.key} options={pair.map((r) => ({ value: r.key, label: bandLabel(r.config!.band) }))} onChange={setPicked} />}
                <Swap as="div" fit on={code ? code.ssid : is}>
                    {code
                        ? (
                            <div className="grid justify-items-center gap-4">
                                <div className="rounded-xl border border-border bg-white p-3.5">
                                    <QRCodeSVG value={joinCode({ ...code, hidden: shown.config?.hidden })} size={208} fgColor="#0f172a" bgColor="#ffffff" title={t("wifi.codeFor", { name: code.ssid })} />
                                </div>
                                <div>
                                    <p className="font-semibold">{t("wifi.joinName", { name: code.ssid })}</p>
                                    <p className="text-sm text-text-secondary">{t("wifi.pointCamera")}</p>
                                </div>
                            </div>
                        )
                        : (
                            <div className="grid justify-items-center gap-4">
                                <span className="grid size-14 place-items-center rounded-full bg-surface-3">{is === "off" || is === "failed" ? <WifiOff aria-hidden className="size-6" /> : <Wifi aria-hidden className="size-6" />}</span>
                                <p className="max-w-60 text-sm text-text-secondary">{t(!on ? "wifi.codeLater" : shows === "off" || shows === "failed" || shows === "starting" ? "wifi.codeWaits" : secret.isError ? "wifi.codeFailed" : "wifi.codeSoon")}</p>
                            </div>
                        )}
                </Swap>
            </div>
            <ChangeDialog change={change} onClose={() => setChange(null)} />
        </section>
    )
}
