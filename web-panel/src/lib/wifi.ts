import i18n from "@/i18n"
import { ltr } from "@/lib/net-format"
import { beaconableChannels } from "@/lib/api/network"
import type { RadioView, WifiAPRequest, WifiBand, WifiChannel, WifiLive } from "@/lib/types/network"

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

/** Bands the card has. */
export const bandsOf = (radio: RadioView) =>
    (["2g", "5g", "6g"] as WifiBand[]).filter((b) => (radio.bands[b]?.length ?? 0) > 0)

/** Bands for the home Wi-Fi. A card can join a network on 6 GHz, but the router can't make one there. */
export const homeBandsOf = (radio: RadioView) => bandsOf(radio).filter((b) => b !== "6g")

/** The kernel also says 00, 98 or 99, and those mean no country is set. */
const countryOf = (code = "") => (/^[a-z]{2}$/i.test(code) ? code.toUpperCase() : "")

/** The channels allowed for the home Wi-Fi, or null when only another country's are known. */
export function homeChannels(radio: RadioView, band: WifiBand, country: string): WifiChannel[] | null {
    if (!radio.country_code_set || (country && country !== radio.country_code)) return null
    return beaconableChannels(radio, band)
}

/** What a Wi-Fi password can be, here, in the wizard and on the router. A key of 64 digits is none: WPA3 can't use it. */
export const goodPassword = (text: string) => /^[\x20-\x7e]{8,63}$/.test(text)

export function wifiDraft(radio: RadioView): WifiDraft {
    const c = radio.mode === "station" ? undefined : radio.config
    const country = countryOf(c?.country_code) || countryOf(radio.country_code)
    const has = homeBandsOf(radio)
    const open = has.filter((b) => homeChannels(radio, b, country)?.length !== 0)
    const bands = open.length > 0 ? open : has
    const band = bands.find((b) => b === c?.band) ?? bands[0] ?? "2g"
    const allowed = homeChannels(radio, band, country)
    // Easy shows none of these three, so what isn't allowed any more must not come back from here.
    const keeps = c?.band === band && (!allowed || allowed.some((ch) => ch.number === c.channel))
    return {
        ssid: c?.ssid ?? "",
        psk: null,
        both: !!radio.can_both_bands && (c?.ssid ? !!c.both_bands : true),
        band,
        channel: keeps ? c.channel : 0,
        country,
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
    if (draft.psk === null ? !stored : !goodPassword(draft.psk)) errors.psk = i18n.t("router:wifi.error.password")
    if (draft.country && !/^[A-Z]{2}$/.test(draft.country)) errors.country = i18n.t("router:wifi.error.country")
    return errors
}

/** The one that carries the home Wi-Fi, or could. One that is unplugged still carries it. */
export function homeRadio(radios: RadioView[]): RadioView | undefined {
    const makes = radios.filter((r) => r.mode === "ap" && (r.supports_ap || !r.phy))
    return makes.find((r) => r.config?.enabled && !r.config.follows_id)
        ?? makes.find((r) => r.config?.ssid && !r.config.follows_id)
        ?? makes[0]
        ?? radios.find((r) => r.supports_ap && r.interface_id && r.mode === "" && !r.sibling_role)
}

/** The cards that should be sending out this name: one, or one for each band. */
const homeCards = (radios: RadioView[], main: RadioView) => radios.filter((r) => r.mode === "ap" && r.config?.enabled && r.config.ssid === main.config?.ssid)

const BEST: WifiLive["state"][] = ["on", "starting", "unknown", "failed"]

/** Two cards can carry the home Wi-Fi, and one that works is enough. */
export function homeState(radios: RadioView[], main: RadioView): WifiLive["state"] {
    const cards = homeCards(radios, main)
    return BEST.find((s) => cards.some((r) => r.live.state === s)) ?? "off"
}

/** What is wrong with the home Wi-Fi and what to do, for each card that doesn't work. */
export function homeTrouble(radios: RadioView[], main: RadioView): string[] {
    const cards = homeCards(radios, main)
    const other = radios.some((r) => r.supports_ap && r.mode === "" && !r.sibling_role)
    return cards.filter((r) => r.live.state === "failed").map((r) => [
        cards.length > 1 && i18n.t("router:wifi.bandFailed", { band: bandLabel(r.config!.band) }),
        wifiWhy(r),
        r.live.reason === "unplugged" && other && i18n.t("router:wifi.useOther"),
    ].filter(Boolean).join(" "))
}

/** Why a card doesn't do its job, and what to do about it. */
export const wifiWhy = (r: RadioView) => (r.mode === "station"
    ? i18n.t(`router:wifi.lineWhy.${r.live.reason}`, { ssid: r.config?.ssid })
    : i18n.t(`router:wifi.why.${r.live.reason}`, { port: ltr(r.if_name) }))

const escaped = (text: string) => text.replace(/([\\;,:"])/g, "\\$1")

/** What a phone's camera reads to join. */
export function joinCode({ ssid, psk, hidden }: { ssid: string; psk: string; hidden?: boolean }): string {
    return `WIFI:T:WPA;S:${escaped(ssid)};P:${escaped(psk)};${hidden ? "H:true;" : ""};`
}
