import { useState } from "react"
import { useTranslation } from "react-i18next"
import { RefreshCw } from "lucide-react"
import { Reveal } from "@/components/motion"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { joinNetwork } from "@/components/network/wifi-changes"
import { ChangeFlow } from "@/components/router/change-flow"
import { Field } from "@/components/router/parts"
import { SecretInput } from "@/components/router/secret-input"
import type { Change } from "@/components/router/use-armed-change"
import { signalBars } from "@/lib/api/network"
import { useScanWifi } from "@/lib/queries/use-network"
import { toast } from "@/lib/toast"
import { cn } from "@/lib/utils"
import type { RadioView } from "@/lib/types/network"

/** Picks the network an internet line over Wi-Fi joins. */
export function WifiJoinDialog({ radio, onClose }: { radio: RadioView; onClose: () => void }) {
    const { t } = useTranslation("router")
    const scan = useScanWifi()
    const [ssid, setSsid] = useState(radio.config?.ssid ?? "")
    const [psk, setPsk] = useState("")
    const [change, setChange] = useState<Change | null>(null)

    const look = async () => {
        try {
            const found = await scan.mutateAsync(radio.key)
            if (found.length === 0) toast.info(t("wifi.nothingFound"))
        } catch (error) {
            toast.error(t("wifi.scanFailed"), { description: error instanceof Error ? error.message : undefined })
        }
    }

    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="max-w-[480px] overflow-y-auto">
                {change ? <ChangeFlow change={change} onBack={() => setChange(null)} onClose={onClose} /> : (
                    <form noValidate className="grid gap-5" onSubmit={(e) => { e.preventDefault(); if (ssid.trim()) setChange(joinNetwork(radio, ssid.trim(), psk)) }}>
                        <DialogHeader className="border-0 pb-0 pe-8 text-start">
                            <DialogTitle className="leading-6">{t("wifi.chooseTitle")}</DialogTitle>
                            <DialogDescription className="text-text-secondary">{t("wifi.chooseLead")}</DialogDescription>
                        </DialogHeader>
                        <Button type="button" variant="outline" className="justify-self-start max-md:h-11" loading={scan.isPending} onClick={() => void look()}><RefreshCw aria-hidden />{t("wifi.scan")}</Button>
                        <Reveal open={!!scan.data?.length}>
                            <ul aria-label={t("wifi.nearby")} className="max-h-60 divide-y divide-border-subtle overflow-y-auto rounded-md border border-border">
                                {scan.data?.map((n) => (
                                    <li key={n.ssid}>
                                        <button
                                            type="button"
                                            aria-pressed={n.ssid === ssid}
                                            className={cn("flex min-h-11 w-full items-center gap-3 px-3 text-start text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-none", n.ssid === ssid && "bg-accent font-semibold")}
                                            onClick={() => { setSsid(n.ssid); setPsk("") }}
                                        >
                                            <Bars dbm={n.signal_dbm} />
                                            <span className="min-w-0 flex-1 truncate"><bdi>{n.ssid}</bdi></span>
                                            <span className="text-xs font-normal text-text-secondary">{n.connected ? t("wifi.joinedNow") : n.security}</span>
                                        </button>
                                    </li>
                                ))}
                            </ul>
                        </Reveal>
                        <Field label={t("wifi.name")}>
                            {(c) => <Input {...c} className="h-11" autoComplete="off" value={ssid} onChange={(e) => setSsid(e.target.value)} />}
                        </Field>
                        <Field label={t("wifi.password")} hint={t("wifi.openHint")}>
                            {(c) => <SecretInput {...c} value={psk} onChange={(e) => setPsk(e.target.value)} />}
                        </Field>
                        <div className="flex justify-end gap-2 border-t border-border-subtle pt-4 [&>button]:max-md:h-11">
                            <Button type="button" variant="outline" onClick={onClose}>{t("change.cancel")}</Button>
                            <Button type="submit" disabled={!ssid.trim()}>{t("wifi.join")}</Button>
                        </div>
                    </form>
                )}
            </DialogContent>
        </Dialog>
    )
}

function Bars({ dbm }: { dbm: number }) {
    const { t } = useTranslation("router")
    const bars = signalBars(dbm)
    return (
        <span role="img" aria-label={t("wifi.signal", { bars })} className="flex shrink-0 items-end gap-0.5">
            {[1, 2, 3, 4].map((n) => <span key={n} className={cn("w-[3px] rounded-sm", n <= bars ? "bg-foreground" : "bg-border-strong")} style={{ height: n * 3 + 2 }} />)}
        </span>
    )
}
