import { useCallback, useState } from "react"
import type { WANConfig } from "@/lib/types/network"
import type { HomeVPNWay, VPNServerRequest } from "@/lib/types/home-vpn"
import type { SetupKind, SetupLine, SetupRequest, SetupWifi, VPNSource } from "@/lib/types/setup"
import { ipText, joinedName, maskBits, readHome, splitName, type ByHand } from "./rules"

export type LineId = "domestic" | "starlink"

export interface LineAnswer {
    /** null until somebody picks: then the port the check found counts. */
    port: number | null
    via: "cable" | "wifi"
    label: string
    byHand: ByHand | null
    /** The Wi-Fi this line comes in over. */
    join: { ssid: string; secure: boolean } | null
    /** The router already knows the password of this one. */
    knownWifi: string
    /** What a set-up line has now, so nothing else about it gets lost. */
    saved: WANConfig | null
}

/** How people away from home get in. The VPS password and key are never in here. */
export interface VPNServerAnswer {
    on: boolean
    way: HomeVPNWay | null
    person: string
    host: string
    /** 0 lets the panel choose. */
    port: number
    site: string
    vps: {
        address: string
        sshPort: number
        user: string
        system: string
        /** Where phones come in. */
        port: number
        /** The port that was picked, 0 for the usual one, and what has it when `port` is another. */
        wanted: number
        takenBy: string
    }
    /** Names the login the panel holds, so it may survive a reload. */
    loginId: string
    /** The public address the check found. */
    found: string
    /** Which lines and port the last check was about, so a look back doesn't start another. */
    checked: string
    /** "Check again" was pressed for these, which opens the way on. */
    again: boolean
    /** Goes on without a public address, for two modems in a row. */
    anyway: boolean
    /** The one this router has already. Its VPS needs no login again. */
    saved: { on: boolean; way: HomeVPNWay; host: string; address: string; port: number } | null
}

/** The VPS this router uses already. Only the install opens a port there, so its port stays. */
export const sameVPS = ({ saved, vps }: VPNServerAnswer) => (saved?.way === "vps" && saved.address === vps.address ? saved : null)

/** Somebody has a code already. */
export const hasPeople = (v: VPNServerAnswer) => !!v.saved && v.person.trim() !== ""

/** A domain that leads home is no use for a VPS, and the other way round. */
export const onWay = (v: VPNServerAnswer, way: HomeVPNWay): VPNServerAnswer =>
    v.way === way ? v : { ...v, way, host: v.saved?.way === way ? v.saved.host : "" }

export interface WifiAnswer {
    ssid: string
    /** Two cards, one for each band. */
    both: boolean
    /** Each band gets a name of its own, made from `ssid`. */
    split: boolean
    /** The name 5 GHz has when somebody chose it by hand. */
    ssid5g: string
    off: boolean
    known: boolean
}

/** The names this makes: one, or one for each band. */
export const wifiNamesOf = (w: WifiAnswer): string[] =>
    !w.both || !w.split ? [w.ssid.trim()] : w.ssid5g ? [w.ssid.trim(), w.ssid5g] : splitName(w.ssid)

export interface Answers {
    /** The router is set up already and this changes it. */
    again: boolean
    /** The settings these answers started from, as `originOf` writes them. */
    from: string
    setup: SetupKind | null
    domestic: LineAnswer
    starlink: LineAnswer
    home: { ports: number[] | null; address: string; low: string; high: string }
    wifi: WifiAnswer
    vpn: { source: VPNSource; name: string; server: string; known: boolean }
    vpnServer: VPNServerAnswer
    /** Secrets typed so far. They don't survive a reload, and then have to be typed again. */
    typed: { psk: boolean; vpn: boolean; domestic: boolean; starlink: boolean }
}

/** Only ever in memory. */
export interface Secrets {
    psk: string
    vpn: string
    domestic: string
    starlink: string
}

const NO_LINE: LineAnswer = { port: null, via: "cable", label: "", byHand: null, join: null, knownWifi: "", saved: null }

export const NO_ANSWERS: Answers = {
    again: false,
    from: "",
    setup: null,
    domestic: NO_LINE,
    starlink: NO_LINE,
    home: { ports: null, address: "", low: "", high: "" },
    wifi: { ssid: "", both: true, split: false, ssid5g: "", off: false, known: false },
    vpn: { source: "nasnet", name: "", server: "", known: false },
    vpnServer: {
        on: false, way: null, person: "", host: "", port: 0, site: "", vps: { address: "", sshPort: 22, user: "root", system: "", port: 0, wanted: 0, takenBy: "" }, loginId: "",
        found: "", checked: "", again: false, anyway: false, saved: null,
    },
    typed: { psk: false, vpn: false, domestic: false, starlink: false },
}

export const NO_SECRETS: Secrets = { psk: "", vpn: "", domestic: "", starlink: "" }

const STORAGE_KEY = "nasnet-panel.setup.router"

export function readAnswers(): Answers | null {
    try {
        const v = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "null") as Partial<Answers> | null
        if (!v || typeof v !== "object") return null
        // Filled up, in case an older panel wrote it.
        return {
            ...NO_ANSWERS,
            ...v,
            domestic: { ...NO_LINE, ...v.domestic },
            starlink: { ...NO_LINE, ...v.starlink },
            home: { ...NO_ANSWERS.home, ...v.home },
            wifi: { ...NO_ANSWERS.wifi, ...v.wifi },
            vpn: { ...NO_ANSWERS.vpn, ...v.vpn },
            vpnServer: { ...NO_ANSWERS.vpnServer, ...v.vpnServer, vps: { ...NO_ANSWERS.vpnServer.vps, ...v.vpnServer?.vps } },
            typed: { ...NO_ANSWERS.typed, ...v.typed },
        }
    } catch {
        return null
    }
}

export function storeAnswers(answers: Answers | null) {
    try {
        if (answers) sessionStorage.setItem(STORAGE_KEY, JSON.stringify(answers))
        else sessionStorage.removeItem(STORAGE_KEY)
    } catch {
        // A private window may refuse; the answers then live until a reload.
    }
}

function byHandOf(wan: WANConfig | undefined): ByHand | null {
    if (wan?.method !== "static") return null
    const [address, bits] = wan.static_address.split("/")
    const size = maskBits(bits ?? "")
    return {
        address,
        mask: size === null ? "" : ipText((0xffffffff << (32 - size)) >>> 0),
        gateway: wan.static_gateway,
        dns: (wan.dns_servers ?? []).join(", "),
    }
}

function lineOf(line: SetupLine | null, known: boolean): LineAnswer {
    if (!line) return NO_LINE
    const ssid = line.join?.ssid ?? ""
    return {
        port: line.interface_id,
        via: line.join ? "wifi" : "cable",
        label: line.label,
        byHand: byHandOf(line.wan),
        join: line.join ? { ssid, secure: true } : null,
        knownWifi: known ? ssid : "",
        saved: line.wan ?? null,
    }
}

function wifiNameFrom(wifi: SetupWifi | null): Pick<WifiAnswer, "ssid" | "split" | "ssid5g"> {
    const { ssid = "", ssid_5g = "" } = wifi ?? {}
    // the same name on both bands is one Wi-Fi, not two
    const other = ssid_5g === ssid ? "" : ssid_5g
    const from = other ? joinedName(ssid, other) : null
    return { ssid: from ?? ssid, split: !!other, ssid5g: from ? "" : other }
}

function vpnServerOf(req: VPNServerRequest | null | undefined, known: boolean): VPNServerAnswer {
    const none = NO_ANSWERS.vpnServer
    if (!req?.way) return none
    const { on, way, person, host, port, site, vps } = req
    return {
        ...none, on, way, person, host, site, port: vps ? 0 : port,
        vps: vps ? { ...none.vps, address: vps.address, sshPort: vps.ssh_port || 22, user: vps.user || "root", port } : none.vps,
        saved: known ? { on, way, host, address: vps?.address ?? "", port } : null,
    }
}

/** The router's settings in one line, to see later whether they changed. Never with a secret in it. */
export const originOf = (current: SetupRequest | undefined) =>
    current ? JSON.stringify(current, (key, value: unknown) => (key === "psk" || key === "text" ? undefined : value)) : ""

/**
 * Answers from a setup the router told us about. `known` means the router has
 * its passwords, so an empty one keeps what is there.
 */
export function fromRequest(req: SetupRequest, known: boolean): Answers {
    const home = readHome(req.home?.cidr ?? "")
    const own = req.vpn?.source === "own"
    return {
        ...NO_ANSWERS,
        again: known,
        from: known ? originOf(req) : "",
        setup: req.setup || null,
        domestic: lineOf(req.domestic, known),
        starlink: lineOf(req.starlink, known),
        home: {
            ports: req.home?.interface_ids ?? null,
            address: home ? (home.bits === 24 ? home.address : `${home.address}/${home.bits}`) : "",
            low: req.home?.dhcp_low ?? "",
            high: req.home?.dhcp_high ?? "",
        },
        wifi: {
            ...wifiNameFrom(req.wifi),
            both: req.wifi ? req.wifi.both_bands : true,
            off: !req.wifi,
            known: known && !!req.wifi,
        },
        vpn: { source: own ? "own" : "nasnet", name: own ? (req.vpn.name ?? "") : "", server: "", known: known && own },
        vpnServer: vpnServerOf(req.vpn_server, known),
        typed: {
            psk: !known && !!req.wifi,
            vpn: !known && own,
            domestic: !known && !!req.domestic?.join,
            starlink: !known && !!req.starlink?.join,
        },
    }
}

export type AnswerChange = Partial<Answers> | ((old: Answers) => Partial<Answers>)

export function useAnswers(first: () => Answers) {
    const [answers, setAnswers] = useState(first)
    const [secrets, setSecrets] = useState(NO_SECRETS)
    const update = useCallback((change: AnswerChange) => {
        setAnswers((old) => {
            const next = { ...old, ...(typeof change === "function" ? change(old) : change) }
            storeAnswers(next)
            return next
        })
    }, [])
    const setSecret = useCallback((key: keyof Secrets, value: string) => {
        setSecrets((old) => ({ ...old, [key]: value }))
        update((old) => ({ typed: { ...old.typed, [key]: value !== "" } }))
    }, [update])
    return { answers, secrets, update, setSecret }
}
