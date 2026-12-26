import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { useWifiForm } from "@/components/network/use-wifi-form"
import { wifiOff } from "@/components/network/wifi-changes"
import { WifiFields } from "@/components/network/wifi-fields"
import { ChangeFlow } from "@/components/router/change-flow"
import type { Change } from "@/components/router/use-armed-change"
import type { NetworkInterfaceView, RadioView } from "@/lib/types/network"

/** The second Wi-Fi card, when it has a name of its own. */
export function WifiDialog({ radio, interfaces, onClose }: { radio: RadioView; interfaces: NetworkInterfaceView[]; onClose: () => void }) {
    const { t } = useTranslation("router")
    const form = useWifiForm(radio, { interfaces, alone: true })
    const [change, setChange] = useState<Change | null>(null)
    const on = radio.mode === "ap" && !!radio.config?.enabled
    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className={change ? "max-w-[480px] overflow-y-auto" : "max-w-[672px] overflow-y-auto"}>
                {change ? <ChangeFlow change={change} onBack={() => setChange(null)} onClose={onClose} /> : (
                    <form noValidate className="grid gap-5" onSubmit={(e) => { e.preventDefault(); setChange(form.change()) }}>
                        <DialogHeader className="border-0 pb-0 pe-8 text-start">
                            <DialogTitle className="leading-6">{t("ports.changeTitle", { port: radio.config?.ssid || radio.if_name })}</DialogTitle>
                            <DialogDescription className="text-text-secondary">{t("wifi.secondLead")}</DialogDescription>
                        </DialogHeader>
                        <WifiFields radio={radio} draft={form.draft} errors={form.errors} full alone onChange={form.patch} />
                        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border-subtle pt-4 [&>button]:max-md:h-11">
                            {on && <Button type="button" variant="ghost" className="-ms-3 me-auto text-destructive-text hover:text-destructive-text" onClick={() => setChange(wifiOff(radio))}>{t("lan.turnOff")}</Button>}
                            <Button type="button" variant="outline" onClick={onClose}>{t("change.cancel")}</Button>
                            <Button type="submit" disabled={on && !form.dirty}>{t(on ? "line.save" : "wifi.turnOn")}</Button>
                        </div>
                    </form>
                )}
            </DialogContent>
        </Dialog>
    )
}
