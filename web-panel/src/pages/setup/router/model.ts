import { defaultWAN } from "@/lib/wan-config"
import { bandsOf } from "@/lib/wifi"
import type { NetworkInterfaceView, RadioView } from "@/lib/types/network"
import type { DetectPort, DetectView, SetupKind, SetupLine, SetupRequest } from "@/lib/types/setup"
import type { HomeVPNWay, VPNServerRequest } from "@/lib/types/home-vpn"
import { sameVPS, wifiNamesOf, type Answers, type LineId, type Secrets, type VPNServerAnswer } from "./answers"
import {
    byHandConfig, byHandProblems, goodPassword, homeProblem, leases, maskBits, nameTooLong, netOf, overlap, readHome,
    refusedWord, type ByHandField, type Net,
} from "./rules"
import type { Away } from "./shown"

export const FORM_STEPS = ["choose", "wan", "wifi", "vpnServer", "review"] as const
export type FormStep = (typeof FORM_STEPS)[number]
export type Step = FormStep | "apply" | "done"

export function asStep(text: string | null | undefined): Step | undefined {
    return ([...FORM_STEPS, "apply", "done"] as Step[]).find((s) => s === text)
}

/** Why a line can't be used the way it is. */
export type LineProblem = "port" | "cable" | "pickWifi" | "wifiPassword" | ByHandField

export interface Line {
    id: LineId
    name: string
    via: "cable" | "wifi"
    /** The port, or the Wi-Fi card. */
    portId: number | null
    port?: DetectPort
    /** Empty while no port is known. */
    portName: string
    address: string
    problem: LineProblem | null
    /** The problem is an empty field, not a wrong one. */
    empty: boolean
    /** A line in use whose cable is out right now. The router takes it that way. */
    unplugged: boolean
}

/** What the VPN server still needs. `login` is one the router no longer holds. */
export type VPNServerProblem = "way" | "vps" | "login" | "person"

export interface VPNServerModel {
    way: HomeVPNWay | null
    /** What stands between a phone and this router. */
    via: Away["via"]
    /** Where phones go. Empty while nobody knows it. */
    address: string
    port: number
    problem: VPNServerProblem | null
}

export type WifiProblem = "name" | "word" | "long" | "password" | "again" | "short"

export interface HomeModel {
    ports: DetectPort[]
    /** As it is shown, without the /24 everyone has. */
    address: string
    range: [string, string] | null
}

export interface Model {
    setup: SetupKind | null
    lines: Line[]
    line: (id: LineId) => Line | undefined
    ports: DetectPort[]
    home: HomeModel
    /** The card that makes the home Wi-Fi, when there is one to spare. */
    card: RadioView | null
    hasRadio: boolean
    /** A card that can join a network, for a line without a cable. */
    joinCard: (id: LineId) => RadioView | null
    wifi: { ssid: string; names: string[]; both: boolean } | null
    /** The names this router makes now. */
    wifiNames: string[]
    wifiProblem: WifiProblem | null
    /** A pasted VPN that was lost in a reload. */
    vpnMissing: boolean
    /** null when it is off, or this home has no line for it. */
    vpnServer: VPNServerModel | null
    steps: FormStep[]
}

export interface Known {
    detect: DetectView | null
    /** The last finished check. A running one has no suggestion. */
    settled: DetectView | null
    ports: DetectPort[]
    radios: RadioView[]
}

const LINE_IDS: LineId[] = ["domestic", "starlink"]

export function linesOf(setup: SetupKind | null): LineId[] {
    if (setup === "starlink_only") return ["starlink"]
    if (setup === "domestic_only") return ["domestic"]
    return setup ? LINE_IDS : []
}

export const other = (id: LineId): LineId => (id === "domestic" ? "starlink" : "domestic")

const portKey = { domestic: "domestic_id", starlink: "starlink_id" } as const

function cardFor(radios: RadioView[], a: Answers, id: LineId, lines: LineId[]): RadioView | null {
    const able = radios.filter((r) => r.supports_sta && r.interface_id)
    const pick = (line: LineId, except: RadioView | null) => {
        const free = able.filter((r) => r !== except)
        return free.find((r) => r.interface_id === a[line].port) ?? free[0] ?? null
    }
    const them = other(id)
    return pick(id, lines.includes(them) && a[them].via === "wifi" ? pick(them, null) : null)
}

/** The first word that gives something away, in any of the names. */
export const wordIn = (names: string[], have: string[]) => names.map((name) => refusedWord(name, have)).find(Boolean) ?? null

function wifiProblemOf(a: Answers, names: string[], psk: string, have: string[]): WifiProblem | null {
    if (!a.wifi.ssid.trim()) return "name"
    if (wordIn(names, have)) return "word"
    if (names.some(nameTooLong)) return "long"
    if (psk) return goodPassword(psk) ? null : "short"
    if (a.wifi.known) return null
    return a.typed.psk ? "again" : "password"
}

/** The usual port of a site, so nothing on the way finds it odd. */
export const VPN_PORT = 443

const vpsPort = (v: VPNServerAnswer) => sameVPS(v)?.port || v.vps.port

function vpnServerOf(a: Answers, lines: Line[]): VPNServerModel | null {
    const v = a.vpnServer
    const line = lines.find((l) => l.id === "domestic")
    if (!v.on || !line) return null
    const onVPS = v.way === "vps"
    const vps = !v.vps.address ? "vps" : v.loginId || sameVPS(v) ? null : "login"
    return {
        way: v.way,
        via: onVPS ? "vps" : !v.way || (v.found !== "" && v.found === line.address) ? "direct" : "modem",
        address: v.host || (onVPS ? v.vps.address : v.found),
        port: (onVPS ? vpsPort(v) : v.port) || VPN_PORT,
        problem: !v.way ? "way" : (onVPS ? vps : null) ?? (v.person.trim() ? null : "person"),
    }
}

/** The home address nobody chose: the first one no line already uses. */
export function freeHome(taken: Net[]): string {
    const spare = ["10.77.0.1", "10.78.0.1", "192.168.77.1", "172.28.77.1"]
    return spare.find((ip) => !taken.some((net) => overlap(net, netOf(ip, 24)!))) ?? spare[0]
}

/** The networks on the lines, which the home can't have as well. */
export function takenNets(lines: Line[], a: Answers): { name: string; net: Net }[] {
    return lines.flatMap(({ id, name, address }) => {
        const bits = a[id].byHand ? maskBits(a[id].byHand!.mask) : 24
        const net = address && bits !== null ? netOf(address, bits) : null
        return net ? [{ name, net }] : []
    })
}

/** Everything the screens show, worked out from the answers and what the router sees. */
export function buildModel(a: Answers, s: Secrets, known: Known, names: Record<LineId, string>): Model {
    const { ports, radios } = known
    const suggestion = known.settled?.suggestion
    const setup = a.setup ?? (suggestion?.setup || null)
    const needed = linesOf(setup)
    const cablePort = (id: number | null | undefined) => ports.find((p) => p.interface_id === id && p.kind !== "wifi")

    const cardOf = Object.fromEntries(LINE_IDS.map((id) => [id, cardFor(radios, a, id, needed)])) as Record<LineId, RadioView | null>
    const ownPort = (id: LineId) => (a[id].via === "cable" ? cablePort(a[id].port) : undefined)

    const lines = needed.map((id): Line => {
        const answer = a[id]
        const name = answer.label.trim() || names[id]
        const byHand = answer.byHand ? byHandProblems(answer.byHand, answer.saved ?? undefined) : {}
        const field = (["address", "mask", "gateway", "dns"] as const).find((f) => byHand[f])
        const typed = answer.byHand?.address.trim() ?? ""

        if (answer.via === "wifi") {
            const card = cardOf[id]
            const port = card ? ports.find((p) => p.interface_id === card.interface_id) : undefined
            const noPassword = answer.join?.secure && !s[id] && answer.knownWifi !== answer.join.ssid
            return {
                id, name, via: "wifi", portId: card?.interface_id ?? null, port, portName: card?.if_name ?? "",
                address: answer.byHand ? typed : (port?.address ?? ""),
                problem: !answer.join ? "pickWifi" : noPassword ? "wifiPassword" : (field ?? null),
                empty: !!field && !!byHand[field]?.empty,
                unplugged: false,
            }
        }
        // A port somebody picked for the other line isn't suggested here as well.
        const suggested = cablePort(suggestion?.[portKey[id]])
        const taken = needed.includes(other(id)) ? ownPort(other(id)) : undefined
        const port = ownPort(id) ?? (suggested && suggested !== taken ? suggested : undefined)
        const unplugged = a.again && !!answer.saved && !!port && !port.cable
        return {
            id, name, via: "cable", portId: port?.interface_id ?? null, port, portName: port?.if_name ?? "",
            address: answer.byHand ? typed : (port?.address ?? ""),
            problem: !port ? "port" : (field ?? (port.cable || unplugged ? null : "cable")),
            empty: !!field && !!byHand[field]?.empty,
            unplugged,
        }
    })

    const used = lines.map((l) => l.portId)
    const suggestedHome = known.settled?.state === "done" ? suggestion?.home_ids : undefined
    const homeIds = a.home.ports ?? suggestedHome ?? ports.filter((p) => p.kind === "ethernet").map((p) => p.interface_id)
    const address = a.home.address || freeHome(takenNets(lines, a).map((t) => t.net))
    const home = readHome(address)

    const joined = lines.filter((l) => l.via === "wifi").map((l) => radios.find((r) => r.interface_id === l.portId)?.phy)
    const card = radios
        .filter((r) => r.supports_ap && r.interface_id && !joined.includes(r.phy))
        .sort((x, y) => Number(y.mode === "ap") - Number(x.mode === "ap") || Number(!!y.can_both_bands) - Number(!!x.can_both_bands)
            // 2.4 GHz reaches further, for when only one of them makes the Wi-Fi
            || Number(bandsOf(y).includes("2g")) - Number(bandsOf(x).includes("2g")))[0] ?? null

    const vpnServer = vpnServerOf(a, lines)

    const wifiNames = radios.flatMap((r) => (r.config?.mode === "ap" && r.config.ssid ? [r.config.ssid] : []))

    const both = a.wifi.both && !!card?.can_both_bands
    const ssids = wifiNamesOf({ ...a.wifi, both })

    return {
        setup,
        lines,
        line: (id) => lines.find((l) => l.id === id),
        ports: ports.filter((p) => p.kind !== "wifi"),
        home: {
            ports: ports.filter((p) => homeIds.includes(p.interface_id) && !used.includes(p.interface_id) && p.kind !== "wifi"),
            address,
            range: home && !homeProblem(address) ? (a.home.low && a.home.high ? [a.home.low, a.home.high] : leases(home)) : null,
        },
        card,
        hasRadio: radios.some((r) => r.phy),
        joinCard: (id) => cardOf[id],
        wifi: card && !a.wifi.off ? { ssid: ssids[0], names: ssids, both } : null,
        wifiNames,
        wifiProblem: card && !a.wifi.off ? wifiProblemOf(a, ssids, s.psk, wifiNames) : null,
        vpnMissing: a.vpn.source === "own" && !s.vpn && !a.vpn.known,
        vpnServer,
        steps: FORM_STEPS.filter((step) => (step !== "wifi" || card !== null) && (step !== "vpnServer" || vpnServer !== null)),
    }
}

/** The furthest step the answers allow, for an address that asks for more. */
export function stepFor(asked: FormStep, a: Answers, m: Model): FormStep {
    const at = m.steps.indexOf(asked)
    // A step this home doesn't have leads to the one after it.
    if (at < 0) return FORM_STEPS.slice(FORM_STEPS.indexOf(asked)).find((step) => m.steps.includes(step)) ?? "review"
    if (at > 0 && !a.setup) return "choose"
    if (at > 1 && m.lines.some((l) => l.portId === null || l.problem === "pickWifi")) return "wan"
    if (asked === "review" && ["name", "word", "password"].includes(m.wifiProblem ?? "")) return "wifi"
    if (asked === "review" && ["way", "vps", "person"].includes(m.vpnServer?.problem ?? "")) return "vpnServer"
    return asked
}

function lineRequest(line: Line, a: Answers, s: Secrets): SetupLine {
    const answer = a[line.id]
    const slot = line.id === "starlink" ? "secondary" : "domestic"
    const saved = answer.saved ?? undefined
    const wan = answer.byHand
        ? byHandConfig(answer.byHand, saved, line.id === "starlink")
        : saved && saved.method !== "static"
          ? saved
          : { ...saved, ...defaultWAN(slot) }
    return {
        interface_id: line.portId ?? 0,
        label: line.name,
        wan,
        ...(line.via === "wifi" && answer.join ? { join: { ssid: answer.join.ssid, psk: s[line.id] } } : {}),
    }
}

export function vpnServerRequest(a: Answers, m: Model): VPNServerRequest | null {
    const v = a.vpnServer
    const onVPS = v.way === "vps"
    // Left out it stays as it is. Without a home internet line the router turns it off and says so.
    if (!v.way || !m.line("domestic") || (!v.on && !v.saved)) return null
    return {
        on: v.on, way: v.way, person: v.person.trim(), host: v.host, port: onVPS ? vpsPort(v) : v.port || VPN_PORT, site: v.site,
        vps: onVPS ? { address: v.vps.address, ssh_port: v.vps.sshPort, user: v.vps.user, login_id: v.loginId } : null,
    }
}

export function toRequest(a: Answers, s: Secrets, m: Model, requestId: string, confirmed = false): SetupRequest {
    const domestic = m.line("domestic")
    const starlink = m.line("starlink")
    const own = a.vpn.source === "own"
    const vpnServer = vpnServerRequest(a, m)
    return {
        request_id: requestId,
        setup: m.setup ?? "two_lines",
        domestic: domestic ? lineRequest(domestic, a, s) : null,
        starlink: starlink ? lineRequest(starlink, a, s) : null,
        home: {
            interface_ids: m.home.ports.map((p) => p.interface_id),
            cidr: m.home.address.includes("/") ? m.home.address : `${m.home.address}/24`,
            ...(a.home.low && a.home.high ? { dhcp_low: a.home.low, dhcp_high: a.home.high } : {}),
        },
        wifi: m.wifi && m.card
            ? {
                  interface_id: m.card.interface_id,
                  ssid: m.wifi.ssid,
                  psk: s.psk,
                  both_bands: m.wifi.both,
                  ...(m.wifi.names.length > 1 ? { ssid_5g: m.wifi.names[1] } : {}),
              }
            : null,
        vpn: own ? { source: "own", text: s.vpn, name: a.vpn.name } : { source: "nasnet" },
        ...(vpnServer ? { vpn_server: vpnServer } : {}),
        confirmed,
    }
}

export type Part = "lines" | "vpn" | "wifi" | "homePorts" | "homeAddress" | "vpnServer"

interface Whole {
    answers: Answers
    secrets: Secrets
    model: Model
}

/** The parts the router would get the same way as before. */
export function stayingParts(next: Whole, now: Whole): Record<Part, boolean> {
    const parts = ({ answers, secrets, model }: Whole): Record<Part, unknown> => {
        const r = toRequest(answers, secrets, model, "")
        return {
            lines: [r.setup, r.domestic, r.starlink], vpn: r.vpn, wifi: r.wifi, homePorts: r.home.interface_ids,
            // The range as it comes out, because leaving it empty means the usual one.
            homeAddress: [r.home.cidr, model.home.range],
            vpnServer: r.vpn_server,
        }
    }
    const [a, b] = [parts(next), parts(now)]
    const same = (part: Part) => JSON.stringify(a[part]) === JSON.stringify(b[part])
    return { lines: same("lines"), vpn: same("vpn"), wifi: same("wifi"), homePorts: same("homePorts"), homeAddress: same("homeAddress"), vpnServer: same("vpnServer") }
}

/** Good enough to pick ports by when the check itself can't run. */
export function plainPorts(rows: NetworkInterfaceView[]): DetectPort[] {
    return rows
        .filter((r) => r.present && !r.phy && /^(eth_|tether_)/.test(r.source))
        .map((r) => ({
            interface_id: r.id, key: r.key, if_name: r.if_name,
            kind: r.source === "eth_usb" || r.source.startsWith("tether_") ? "usb" : "ethernet",
            driver: r.driver, speed_mbit: r.speed_mbit, cable: r.carrier, cable_changed_at: null,
            state: r.carrier ? "waiting" : "no_cable", address: r.addrs[0]?.split("/")[0] ?? "", gateway: "", public_ip: "",
            dish: false, reaches: "", guess: "", reason: "", you: false, role: r.role,
        }))
}
