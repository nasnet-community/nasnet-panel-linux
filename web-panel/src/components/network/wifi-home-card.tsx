import { useState } from "react"
import { Link } from "react-router"
import { useTranslation } from "react-i18next"
import { QRCodeSVG } from "qrcode.react"
import { Wifi, WifiOff } from "lucide-react"
import { Swap } from "@/components/motion"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { useWifiForm } from "@/components/network/use-wifi-form"
import { wifiOff } from "@/components/network/wifi-changes"
import { WifiFields } from "@/components/network/wifi-fields"
import { ChangeDialog } from "@/components/router/change-flow"
import { TEXT_ACTION } from "@/components/router/parts"
import type { Change } from "@/components/router/use-armed-change"
import { useWifiPassword } from "@/lib/queries/use-network"
import { joinCode } from "@/lib/wifi"
import type { PanelMode } from "@/lib/types/setup"
import type { NetworkInterfaceView, RadioView } from "@/lib/types/network"

interface Props {
    radio: RadioView
    interfaces: NetworkInterfaceView[]
    /** Without a home network there is nothing to join. */
    homeOn: boolean
    devices?: number
    mode: PanelMode
}

/** The home Wi-Fi: on or off, its name and password, and a code to join it. */
export function WifiHomeCard({ radio, interfaces, homeOn, devices, mode }: Props) {
    const { t } = useTranslation("router")
    const made = radio.mode === "ap" && !!radio.config?.ssid
    const on = made && !!radio.config?.enabled
    const password = useWifiPassword(radio.key, made)
    const code = on ? password.data : undefined
    const form = useWifiForm(radio, interfaces)
    const [change, setChange] = useState<Change | null>(null)

    const save = () => {
        const next = form.change()
        if (next) setChange(next)
    }

    return (
        <section aria-labelledby="wifi-is" className="grid overflow-hidden rounded-xl border border-border bg-surface shadow-sm lg:grid-cols-[minmax(0,1fr)_440px]">
            <form noValidate className="grid content-start gap-6 p-4 md:p-8" onSubmit={(e) => { e.preventDefault(); save() }}>
                <div className="flex items-center justify-between gap-4">
                    <Swap as="div" fit on={on}>
                        <h2 id="wifi-is" className="text-[26px] leading-[34px] font-semibold tracking-tight">{t(on ? "wifi.on" : "wifi.off")}</h2>
                        <p className="mt-1 text-text-secondary">
                            {!homeOn ? <>{t("wifi.needsHome")} <Link to="/lan" className={TEXT_ACTION}>{t("wifi.openLan")}</Link></>
                                : on ? devices !== undefined && t("wifi.devices", { count: devices })
                                    : t(made ? "wifi.offLead" : "wifi.newLead")}
                        </p>
                    </Swap>
                    {made && <Switch checked={on} disabled={!homeOn && !on} aria-label={t("wifi.title")} onCheckedChange={(next) => (next ? save() : setChange(wifiOff(radio)))} />}
                </div>
                <WifiFields radio={radio} draft={form.draft} password={password.data?.psk} errors={form.errors} full={mode === "advanced"} disabled={!homeOn} onChange={form.patch} />
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                    <Button type="submit" className="max-md:h-11" disabled={!homeOn || (on && !form.dirty)}>{t(on ? "line.save" : "wifi.turnOn")}</Button>
                    {on && <p className="text-sm text-text-secondary">{t("wifi.saveHint")}</p>}
                </div>
            </form>
            <Swap as="div" fit on={code ? "code" : on} className="content-center border-border bg-surface-alt p-6 text-center max-lg:border-t lg:border-s">
                {code
                    ? (
                        <div className="grid justify-items-center gap-4">
                            <div className="rounded-xl border border-border bg-white p-3.5">
                                <QRCodeSVG value={joinCode({ ...code, hidden: radio.config?.hidden })} size={208} fgColor="#0f172a" bgColor="#ffffff" title={t("wifi.codeFor", { name: code.ssid })} />
                            </div>
                            <div>
                                <p className="font-semibold">{t("wifi.joinName", { name: code.ssid })}</p>
                                <p className="text-sm text-text-secondary">{t("wifi.pointCamera")}</p>
                            </div>
                        </div>
                    )
                    : (
                        <div className="grid justify-items-center gap-4">
                            <span className="grid size-14 place-items-center rounded-full bg-surface-3">{on ? <Wifi aria-hidden className="size-6" /> : <WifiOff aria-hidden className="size-6" />}</span>
                            <p className="max-w-60 text-sm text-text-secondary">{t(!on ? "wifi.codeLater" : password.isError ? "wifi.codeFailed" : "wifi.codeSoon")}</p>
                        </div>
                    )}
            </Swap>
            <ChangeDialog change={change} onClose={() => setChange(null)} />
        </section>
    )
}
