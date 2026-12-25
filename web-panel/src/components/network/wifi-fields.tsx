import { useTranslation } from "react-i18next"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { Field, Segment } from "@/components/router/parts"
import { SecretInput } from "@/components/router/secret-input"
import { bandLabel, homeBandsOf, homeChannels, type WifiDraft } from "@/lib/wifi"
import { cn } from "@/lib/utils"
import type { RadioView } from "@/lib/types/network"

interface Props {
    radio: RadioView
    draft: WifiDraft
    /** The password in use, when it could be read. */
    password?: string
    errors: Record<string, string>
    full: boolean
    disabled?: boolean
    onChange: (patch: Partial<WifiDraft>) => void
}

/** What a home Wi-Fi needs. Advanced adds what the air side needs. */
export function WifiFields({ radio, draft, password, errors, full, disabled, onChange }: Props) {
    const { t, i18n } = useTranslation("router")
    const stored = radio.mode === "ap" && !!radio.config?.ssid
    const known = homeChannels(radio, draft.band, draft.country)
    const channels = known ?? []
    const left = (radio.bands[draft.band]?.length ?? 0) - channels.length
    // it can be set while the list isn't known yet, and that must stay visible
    const gone = draft.channel !== 0 && !channels.some((c) => c.number === draft.channel)
    return (
        <fieldset disabled={disabled} className="grid gap-6 disabled:opacity-60">
            <div className="grid items-start gap-5 sm:grid-cols-2 sm:gap-6">
                <Field label={t("wifi.name")} error={errors.ssid}>
                    {(c) => <Input {...c} className="h-11" autoComplete="off" value={draft.ssid} onChange={(e) => onChange({ ssid: e.target.value })} />}
                </Field>
                <Field label={t("wifi.password")} hint={t("wifi.passwordHint")} error={errors.psk}>
                    {(c) => <SecretInput {...c} placeholder={stored && password === undefined ? t("wifi.unchanged") : undefined} value={draft.psk ?? password ?? ""} onChange={(e) => onChange({ psk: e.target.value })} />}
                </Field>
            </div>
            {(radio.can_both_bands || full) && (
                <div className="divide-y divide-border-subtle border-y border-border-subtle">
                    {radio.can_both_bands && (
                        <Row label={t("wifi.both")} hint={t("wifi.bothHint")} checked={draft.both} onChange={(both) => onChange({ both, channel: 0 })} />
                    )}
                    {full && (
                        <div className={cn("grid items-start gap-5 py-5", draft.both ? "sm:grid-cols-2" : "sm:grid-cols-3")}>
                            {!draft.both && (
                                <div className="space-y-1.5">
                                    <p className="text-sm font-semibold">{t("wifi.band")}</p>
                                    <Segment size="lg" label={t("wifi.band")} value={draft.band} disabled={disabled} options={homeBandsOf(radio).map((b) => ({ value: b, label: bandLabel(b) }))} onChange={(band) => onChange({ band, channel: 0 })} />
                                </div>
                            )}
                            <Field label={draft.both ? t("wifi.channelOn", { band: bandLabel(draft.band) }) : t("wifi.channel")} hint={!known ? t("wifi.channelLater") : left > 0 && channels.length > 0 ? t("wifi.fewer", { count: left }) : undefined}>
                                {(c) => (
                                    <Select dir={i18n.dir()} value={String(draft.channel)} disabled={disabled} onValueChange={(v) => onChange({ channel: Number(v) })}>
                                        <SelectTrigger className="h-11! w-full" {...c}><SelectValue /></SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value="0">{t("wifi.automatic")}</SelectItem>
                                            {gone && <SelectItem value={String(draft.channel)}>{draft.channel}</SelectItem>}
                                            {channels.map((ch) => <SelectItem key={ch.number} value={String(ch.number)}><bdi dir="ltr">{ch.number} ({ch.freq_mhz} MHz)</bdi></SelectItem>)}
                                        </SelectContent>
                                    </Select>
                                )}
                            </Field>
                            <Field label={t("wifi.country")} hint={t(radio.country_code_set ? "wifi.countryHint" : "wifi.countryMissing")} error={errors.country}>
                                {(c) => <Input {...c} dir="ltr" autoComplete="off" className="h-11 font-mono uppercase" maxLength={2} placeholder={t("wifi.automatic")} value={draft.country} onChange={(e) => {
                                    const country = e.target.value.toUpperCase().replace(/[^A-Z]/g, "")
                                    if (country !== draft.country) onChange({ country, channel: 0 })
                                }} />}
                            </Field>
                        </div>
                    )}
                    {full && <Row label={t("wifi.hide")} hint={t("wifi.hideHint")} checked={draft.hidden} onChange={(hidden) => onChange({ hidden })} />}
                </div>
            )}
            {!full && errors.country && <p role="alert" className="text-sm text-destructive-text">{t("wifi.error.countryHidden")}</p>}
        </fieldset>
    )
}

function Row({ label, hint, checked, onChange }: { label: string; hint: string; checked: boolean; onChange: (on: boolean) => void }) {
    return (
        <label className="flex items-center justify-between gap-4 py-4">
            <span>
                <span className="block font-medium">{label}</span>
                <span className="block text-sm text-text-secondary">{hint}</span>
            </span>
            <Switch aria-label={label} checked={checked} onCheckedChange={onChange} />
        </label>
    )
}
