import i18n from "@/i18n"
import { ltr } from "@/lib/net-format"
import { nameTooLong, refusedWord } from "@/lib/wifi-names"
import type { AddedWifi, AddedWifiRequest, RadioView, WifiAPRequest, WifiBand, WifiLive } from "@/lib/types/network"

const BANDS: Record<WifiBand, string> = { "2g": "2.4 GHz", "5g": "5 GHz", "6g": "6 GHz" }
export const bandLabel = (band: WifiBand) => ltr(BANDS[band] ?? band)

/** The words for one band or two: "5 GHz", "2.4 and 5 GHz". */
export const bandsLabel = (bands: WifiBand[]) => (bands.length > 1 ? i18n.t("router:wifi.bothBands") : bands.map(bandLabel).join(""))

export interface WifiDraft {
    ssid: string
    /** The name on 5 GHz, when each band has its own. The other one is then only for 2.4. */
    ssid5g: string
    /** Null while nobody touched it: the stored one stays. */
    psk: string | null
    both: boolean
    split: boolean
    band: WifiBand
    hidden: boolean
}

/** Bands the card has. */
export const bandsOf = (radio: RadioView) =>
    (["2g", "5g", "6g"] as WifiBand[]).filter((b) => (radio.bands[b]?.length ?? 0) > 0)

/** Bands for the home Wi-Fi. A card can join a network on 6 GHz, but the router can't make one there. */
export const homeBandsOf = (radio: RadioView): WifiBand[] =>
    (radio.ap_bands?.length ? radio.ap_bands : bandsOf(radio)).filter((b) => b !== "6g")

/** What a Wi-Fi password can be, here, in the wizard and on the router. A key of 64 digits is none: WPA3 can't use it. */
export const goodPassword = (text: string) => /^[\x20-\x7e]{8,63}$/.test(text)

/** The home Wi-Fi as it is on this card, and on the one that has the other band under a name of its own. */
export function wifiDraft(radio: RadioView, twin?: RadioView): WifiDraft {
    const c = radio.mode === "station" ? undefined : radio.config
    const bands = homeBandsOf(radio)
    const split = !!twin && !!radio.can_both_bands
    const [on2g, on5g] = c?.band === "5g" ? [twin?.config, c] : [c, twin?.config]
    return {
        ssid: (split ? on2g : c)?.ssid ?? "",
        ssid5g: split ? on5g?.ssid ?? "" : "",
        psk: null,
        both: !!radio.can_both_bands && (c?.ssid ? !!c.both_bands || split : true),
        split,
        band: bands.find((b) => b === c?.band) ?? bands[0] ?? "2g",
        hidden: c?.hidden ?? false,
    }
}

export function wifiRequest(radio: RadioView, draft: WifiDraft): WifiAPRequest {
    return {
        interface_id: radio.interface_id,
        ssid: draft.ssid.trim(),
        psk: draft.psk ?? "",
        band: draft.band,
        hidden: draft.hidden,
        both_bands: draft.both,
        ...(namesOf(draft).length > 1 ? { ssid_5g: draft.ssid5g.trim() } : {}),
    }
}

/** The one name, or the two. */
export const namesOf = (d: WifiDraft) => (d.both && d.split ? [d.ssid.trim(), d.ssid5g.trim()] : [d.ssid.trim()])

/** What is wrong with a name. `have` are on the air already and stay allowed, `taken` belong to another network. */
export function nameError(name: string, have: string[], taken: string[] = []): string | undefined {
    const text = name.trim()
    if (!text) return i18n.t("router:wifi.error.name")
    const word = refusedWord(text, have)
    if (word) return i18n.t(word.line ? "router:wifi.error.refusedLine" : "router:wifi.error.refused", { word: word.typed })
    if (nameTooLong(text)) return i18n.t("router:wifi.error.long")
    if (taken.some((other) => other.trim() === text)) return i18n.t("router:wifi.error.taken")
}

export type Errors = Record<string, string>
const told = (errors: Record<string, string | false | undefined>) => Object.fromEntries(Object.entries(errors).filter(([, text]) => text)) as Errors

const passwordError = (psk: string | null, stored: boolean) =>
    (psk === null ? !stored : !goodPassword(psk)) && i18n.t("router:wifi.error.password")

export function wifiErrors(draft: WifiDraft, stored: boolean, have: string[] = [], taken: string[] = []): Errors {
    const two = namesOf(draft).length > 1
    return told({
        ssid: nameError(draft.ssid, have, taken),
        ssid5g: two && (draft.ssid.trim() === draft.ssid5g.trim() ? i18n.t("router:wifi.error.same") : nameError(draft.ssid5g, have, taken)),
        psk: passwordError(draft.psk, stored),
    })
}

/** The one that carries the home Wi-Fi, or could. One that is unplugged still carries it. */
export function homeRadio(radios: RadioView[]): RadioView | undefined {
    const makes = radios.filter((r) => r.mode === "ap" && (r.supports_ap || !r.phy))
    return makes.find((r) => r.config?.enabled && !r.config.follows_id)
        ?? makes.find((r) => r.config?.ssid && !r.config.follows_id)
        ?? makes[0]
        ?? radios.find((r) => r.supports_ap && r.interface_id && r.mode === "" && !r.sibling_role)
}

/** The card with the other band under its own name, when each band has one. */
export const homeTwin = (radios: RadioView[], main: RadioView) => radios.find((r) =>
    r !== main && r.mode === "ap" && r.config?.ssid && !r.config.follows_id && main.config?.ssid && !main.config.both_bands
    && r.config.ssid !== main.config.ssid && r.config.band !== main.config.band && r.config.enabled === main.config.enabled)

/** The cards that should be sending out the home Wi-Fi: one, or one for each band. */
export const homeCards = (radios: RadioView[]) => radios.filter((r) => r.mode === "ap" && r.config?.enabled && r.config.ssid)

const BEST: WifiLive["state"][] = ["on", "starting", "unknown", "failed"]

/** Two cards can carry the home Wi-Fi, and one that works is enough. */
export function homeState(radios: RadioView[]): WifiLive["state"] {
    const cards = homeCards(radios)
    return BEST.find((s) => cards.some((r) => r.live.state === s)) ?? "off"
}

/** What is wrong with the home Wi-Fi and what to do, for each card that doesn't work. */
export function homeTrouble(radios: RadioView[]): string[] {
    const cards = homeCards(radios)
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

// ── Networks next to the home's own ──────────────────────────────────────

const onBand = (n: Pick<AddedWifi, "band">, band: WifiBand) => n.band === "both" || n.band === band

/** How many more names each band can send, without counting this network. */
export function roomFor(radios: RadioView[], added: AddedWifi[], except?: number): { band: WifiBand; left: number; most: number; card: string }[] {
    return homeCards(radios).filter((r) => r.phy).slice(0, 2).map((r) => {
        const { band } = r.config!
        const most = Math.max(r.max_networks ?? 1, 1)
        const used = 1 + added.filter((n) => n.enabled && n.id !== except && onBand(n, band)).length
        return { band, left: Math.max(most - used, 0), most, card: r.if_name }
    })
}

/** Why no network can be added now, or null. */
export function noRoom(room: ReturnType<typeof roomFor>): string | null {
    if (room.length === 0) return i18n.t("router:wifi.more.needsHome")
    if (room.some((r) => r.left > 0)) return null
    if (room.every((r) => r.most === 1)) return i18n.t("router:wifi.more.oneOnly", { count: room.length })
    return i18n.t("router:wifi.more.full")
}

/** The bands it is on, or would be. */
export const bandsOn = (n: AddedWifi, home: WifiBand[]) => (n.live.state === "on" && n.on_air.length > 0 ? n.on_air : home.filter((b) => onBand(n, b)))

export function addedErrors(n: AddedWifiRequest & { psk: string | null }, was: AddedWifi | null, taken: string[]): Errors {
    return told({ ssid: nameError(n.ssid, was ? [was.ssid] : [], taken), psk: passwordError(n.psk, !!was) })
}

const escaped = (text: string) => text.replace(/([\\;,:"])/g, "\\$1")

/** What a phone's camera reads to join. */
export function joinCode({ ssid, psk, hidden }: { ssid: string; psk: string; hidden?: boolean }): string {
    return `WIFI:T:WPA;S:${escaped(ssid)};P:${escaped(psk)};${hidden ? "H:true;" : ""};`
}
