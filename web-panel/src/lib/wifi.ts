import i18n from "@/i18n"
import { ltr } from "@/lib/net-format"
import type { RadioView, WifiAPRequest, WifiBand } from "@/lib/types/network"

const BANDS: Record<WifiBand, string> = { "2g": "2.4 GHz", "5g": "5 GHz", "6g": "6 GHz" }
export const bandLabel = (band: WifiBand) => ltr(BANDS[band] ?? band)

export interface WifiDraft {
    ssid: string
    /** Null while nobody touched it: the stored one stays. */
    psk: string | null
    both: boolean
    band: WifiBand
    /** 0 lets the router pick. */
    channel: number
    country: string
    hidden: boolean
}

/** Bands the card has, so nobody is offered 6 GHz on a 2.4 one. */
export const bandsOf = (radio: RadioView) =>
    (["2g", "5g", "6g"] as WifiBand[]).filter((b) => (radio.bands[b]?.length ?? 0) > 0)

export function wifiDraft(radio: RadioView): WifiDraft {
    const c = radio.mode === "station" ? undefined : radio.config
    return {
        ssid: c?.ssid ?? "",
        psk: null,
        both: !!radio.can_both_bands && (c?.ssid ? !!c.both_bands : true),
        band: c?.band || bandsOf(radio)[0] || "2g",
        channel: c?.channel ?? 0,
        country: c?.country_code || radio.country_code || "",
        hidden: c?.hidden ?? false,
    }
}

export function wifiRequest(radio: RadioView, draft: WifiDraft): WifiAPRequest {
    return {
        interface_id: radio.interface_id,
        ssid: draft.ssid.trim(),
        psk: draft.psk ?? "",
        country_code: draft.country,
        band: draft.band,
        channel: draft.channel,
        hidden: draft.hidden,
        both_bands: draft.both,
    }
}

const bytes = (text: string) => new TextEncoder().encode(text).length

export function wifiErrors(draft: WifiDraft, stored: boolean): Record<string, string> {
    const errors: Record<string, string> = {}
    const name = bytes(draft.ssid.trim())
    if (name === 0 || name > 32) errors.ssid = i18n.t(name === 0 ? "router:wifi.error.name" : "router:wifi.error.long")
    if (draft.psk === null ? !stored : draft.psk.length < 8 || draft.psk.length > 63) errors.psk = i18n.t("router:wifi.error.password")
    if (draft.country && !/^[A-Z]{2}$/.test(draft.country)) errors.country = i18n.t("router:wifi.error.country")
    return errors
}

/** The one that carries the home Wi-Fi, or could. */
export function homeRadio(radios: RadioView[]): RadioView | undefined {
    const makes = radios.filter((r) => r.mode === "ap" && r.supports_ap)
    return makes.find((r) => r.config?.enabled && !r.config.follows_id)
        ?? makes.find((r) => r.config?.ssid && !r.config.follows_id)
        ?? makes[0]
        ?? radios.find((r) => r.supports_ap && r.mode === "" && !r.sibling_role)
}

const escaped = (text: string) => text.replace(/([\\;,:"])/g, "\\$1")

/** What a phone's camera reads to join. */
export function joinCode({ ssid, psk, hidden }: { ssid: string; psk: string; hidden?: boolean }): string {
    return `WIFI:T:WPA;S:${escaped(ssid)};P:${escaped(psk)};${hidden ? "H:true;" : ""};`
}
