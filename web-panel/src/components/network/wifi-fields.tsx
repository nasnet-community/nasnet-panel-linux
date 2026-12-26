import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Segment } from "@/components/router/parts"
import { WifiNameField, WifiPasswordField, WifiSwitchRow } from "@/components/network/wifi-inputs"
import { bandLabel, homeBandsOf, type WifiDraft } from "@/lib/wifi"
import { joinedName, newName, splitName } from "@/lib/wifi-names"
import type { RadioView, WifiBand } from "@/lib/types/network"

interface Props {
    radio: RadioView
    draft: WifiDraft
    /** The password in use, when it could be read. */
    password?: string
    errors: Record<string, string>
    full: boolean
    /** Only this card: the other band has a name of its own. */
    alone?: boolean
    disabled?: boolean
    onChange: (patch: Partial<WifiDraft>) => void
}

const splitUp = (name: string): Partial<WifiDraft> => {
    const [ssid, ssid5g] = name.trim() ? splitName(name) : ["", ""]
    return { split: true, ssid, ssid5g }
}
const together = (d: WifiDraft): Partial<WifiDraft> => ({ split: false, ssid: joinedName(d.ssid, d.ssid5g) ?? d.ssid, ssid5g: "" })

/** What a home Wi-Fi needs. Advanced adds the bands and hiding the name. */
export function WifiFields({ radio, draft, password, errors, full, alone, disabled, onChange }: Props) {
    const { t } = useTranslation("router")
    const stored = radio.mode === "ap" && !!radio.config?.ssid
    const two = draft.both && draft.split
    const canBoth = !!radio.can_both_bands && !alone
    // Somebody who has one band now finds the way to both in Easy too
    const [oneBand] = useState(!draft.both)
    const bands = homeBandsOf(radio)
    const picksBand = !alone && (canBoth ? full || oneBand : full && bands.length > 1)
    return (
        <fieldset disabled={disabled} className="grid gap-6 disabled:opacity-60">
            <div className="grid items-start gap-5 sm:grid-cols-2 sm:gap-6">
                <WifiNameField
                    label={two ? t("wifi.nameOn", { band: bandLabel("2g") }) : t("wifi.name")} value={draft.ssid} error={errors.ssid} onChange={(ssid) => onChange({ ssid })}
                    onSuggest={() => onChange(two ? splitUp(newName()) : { ssid: newName() })}
                />
                {two && <WifiNameField label={t("wifi.nameOn", { band: bandLabel("5g") })} value={draft.ssid5g} error={errors.ssid5g} onChange={(ssid5g) => onChange({ ssid5g })} />}
                <WifiPasswordField value={draft.psk} known={password} stored={stored} error={errors.psk} hint={two ? t("wifi.passwordBoth") : undefined} onChange={(psk) => onChange({ psk })} />
            </div>
            {(picksBand || canBoth || full) && (
                <div className="divide-y divide-border-subtle border-y border-border-subtle">
                    {picksBand && (
                        <div className="space-y-1.5 py-5">
                            <p className="text-sm font-semibold">{t("wifi.band")}</p>
                            <Segment
                                size="lg" label={t("wifi.band")} value={draft.both ? "both" : draft.band} disabled={disabled}
                                options={[...(canBoth ? [{ value: "both", label: t("wifi.bandBoth") }] : []), ...bands.map((b) => ({ value: b as string, label: bandLabel(b) }))]}
                                onChange={(band) => onChange(band === "both" ? { both: true } : { ...(two ? together(draft) : {}), both: false, band: band as WifiBand })}
                            />
                        </div>
                    )}
                    {canBoth && draft.both && (
                        <WifiSwitchRow label={t("wifi.split")} hint={t(two ? "wifi.splitOn" : "wifi.splitOff")} checked={draft.split} onChange={(on) => onChange(on ? splitUp(draft.ssid) : together(draft))} />
                    )}
                    {full && <WifiSwitchRow label={t("wifi.hide")} hint={t("wifi.hideHint")} checked={draft.hidden} onChange={(hidden) => onChange({ hidden })} />}
                </div>
            )}
        </fieldset>
    )
}
