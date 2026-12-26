import { useState } from "react"
import { useTranslation } from "react-i18next"
import { useQueryClient } from "@tanstack/react-query"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { networkChange, networkDelete, type AddedDraft } from "@/components/network/wifi-changes"
import { WifiNameField, WifiPasswordField, WifiSwitchRow } from "@/components/network/wifi-inputs"
import { ChangeFlow } from "@/components/router/change-flow"
import { Segment } from "@/components/router/parts"
import type { Change } from "@/components/router/use-armed-change"
import { Choices } from "@/pages/setup/router/parts"
import { queryKeys } from "@/lib/queries/keys"
import { addedErrors, bandLabel, type roomFor } from "@/lib/wifi"
import { newName, newPassword } from "@/lib/wifi-names"
import type { AddedWifi, WifiRoute } from "@/lib/types/network"

interface Props {
    /** Null adds one. */
    network: AddedWifi | null
    room: ReturnType<typeof roomFor>
    /** Names of the other networks. */
    taken: string[]
    /** There is a domestic line to use. */
    domestic: boolean
    onClose: () => void
}

/** Adds a network next to the home's own, or changes one. */
export function WifiNetworkDialog({ network, room, taken, domestic, onClose }: Props) {
    const { t } = useTranslation("router")
    const qc = useQueryClient()
    const [fresh] = useState<AddedDraft>(() => ({
        ssid: newName(), psk: newPassword(), route: "split", hidden: false, guest: false, enabled: true,
        band: room.length > 1 && room.some((r) => r.left === 0) ? (room.find((r) => r.left > 0)?.band as "2g" | "5g") : "both",
    }))
    const [draft, setDraft] = useState<AddedDraft>(network ? { ssid: network.ssid, psk: null, band: network.band, route: network.route, hidden: network.hidden, guest: network.guest, enabled: network.enabled } : fresh)
    const [errors, setErrors] = useState<Record<string, string>>({})
    const [change, setChange] = useState<Change | null>(null)
    const patch = (next: Partial<AddedDraft>) => {
        setDraft({ ...draft, ...next })
        setErrors({})
    }
    const dirty = !network || draft.psk !== null || (["ssid", "band", "route", "hidden", "guest"] as const).some((k) => draft[k] !== network[k])

    const send = () => {
        const wrong = addedErrors(draft, network, taken)
        setErrors(wrong)
        if (Object.keys(wrong).length > 0) return
        setChange(networkChange(network, draft, () => network ? qc.invalidateQueries({ queryKey: queryKeys.networkWifiPassword(String(network.id)) }) : undefined))
    }

    // A band whose card is full stays out, unless this network has it already
    const fits = (band: string) => band === network?.band || room.filter((r) => band === "both" || r.band === band).every((r) => r.left > 0)
    const bands = [...(room.length > 1 ? ["both"] : []), ...room.map((r) => r.band as string).sort()].filter(fits)
    const fullCard = room.length > 1 ? room.find((r) => r.left === 0) : undefined
    const routes = (["split", "vpn", "domestic"] as WifiRoute[]).filter((r) => r !== "domestic" || domestic || network?.route === r)

    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className={change ? "max-w-[480px] overflow-y-auto" : "max-w-[560px] overflow-y-auto"}>
                {change ? <ChangeFlow change={change} onBack={() => setChange(null)} onClose={onClose} /> : (
                    <form noValidate className="grid gap-5" onSubmit={(e) => { e.preventDefault(); send() }}>
                        <DialogHeader className="border-0 pb-0 pe-8 text-start">
                            <DialogTitle className="leading-6">{network ? t("ports.changeTitle", { port: network.ssid }) : t("wifi.more.add")}</DialogTitle>
                            <DialogDescription className="text-text-secondary">{t(draft.guest ? "wifi.more.apart" : "wifi.more.sameHome")}</DialogDescription>
                        </DialogHeader>
                        <WifiNameField label={t("wifi.name")} value={draft.ssid} error={errors.ssid} onChange={(ssid) => patch({ ssid })} onSuggest={() => patch({ ssid: newName() })} />
                        <WifiPasswordField value={draft.psk} stored={!!network} startsOpen={!network} error={errors.psk} onChange={(psk) => patch({ psk })} />
                        <div className="space-y-1.5">
                            <p className="text-sm font-semibold">{t("wifi.more.type")}</p>
                            <Choices label={t("wifi.more.type")} value={draft.route} onChange={(route) => patch({ route })} options={routes.map((value) => ({ value, title: t(`wifi.route.${value}`), text: t(`wifi.routeText.${value}`) }))} />
                            {!domestic && <p className="text-sm text-text-secondary">{t("wifi.more.noDomestic")}</p>}
                        </div>
                        {room.length > 1 && (
                            <div className="space-y-1.5">
                                <p className="text-sm font-semibold">{t("wifi.band")}</p>
                                <Segment size="lg" label={t("wifi.band")} value={draft.band as string} options={bands.map((b) => ({ value: b, label: b === "both" ? t("wifi.bandBoth") : bandLabel(b as "2g" | "5g") }))} onChange={(band) => patch({ band: band as AddedDraft["band"] })} />
                                {fullCard && <p className="text-sm text-text-secondary">{t("wifi.more.bandFull", { band: bandLabel(fullCard.band), count: fullCard.most })}</p>}
                            </div>
                        )}
                        <div className="divide-y divide-border-subtle border-y border-border-subtle">
                            <WifiSwitchRow label={t("wifi.more.guest")} hint={t("wifi.more.guestHint")} checked={draft.guest} onChange={(guest) => patch({ guest })} />
                            <WifiSwitchRow label={t("wifi.hide")} hint={t("wifi.hideHint")} checked={draft.hidden} onChange={(hidden) => patch({ hidden })} />
                        </div>
                        <div className="flex flex-wrap items-center justify-end gap-2 [&>button]:max-md:h-11">
                            {network && <Button type="button" variant="ghost" className="-ms-3 me-auto text-destructive-text hover:text-destructive-text" onClick={() => setChange(networkDelete(network))}>{t("wifi.more.delete")}</Button>}
                            <Button type="button" variant="outline" onClick={onClose}>{t("change.cancel")}</Button>
                            <Button type="submit" disabled={!dirty}>{t(network ? "line.save" : "wifi.more.add")}</Button>
                        </div>
                    </form>
                )}
            </DialogContent>
        </Dialog>
    )
}
