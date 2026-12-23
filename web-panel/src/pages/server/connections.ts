import type { TFunction } from "i18next"
import type { Account } from "@/lib/api/accounts"
import type { Inbound } from "@/lib/types"
import type { CoreInbound } from "@/lib/types/cores"
import type { SNI } from "@/lib/types/domains"
import type { PortNote } from "./ports"

export type ConnectionKind = "reality" | "wireguard" | "shadowsocks" | "hysteria2" | "trojan" | "other"

export function kindOf({ protocol, security }: Pick<Inbound, "protocol" | "security">): ConnectionKind {
    switch (protocol.toLowerCase()) {
        case "vless": return security === "reality" ? "reality" : "other"
        case "wireguard": return "wireguard"
        case "shadowsocks": return "shadowsocks"
        case "hysteria2": return "hysteria2"
        case "trojan": return "trojan"
        default: return "other"
    }
}

/** What people call it: its own name, else its kind. */
export function nameOf(inbound: Inbound, t: TFunction<"server">): string {
    const kind = kindOf(inbound)
    return inbound.remark || (kind === "other" ? inbound.protocol.toUpperCase() : t(`kind.${kind}`))
}

/** Its own address. One of this machine itself never gets into a link. */
export const ownAddress = ({ address }: Pick<Inbound, "address">) => (/^(127\.|localhost$|::1$)/.test(address ?? "") ? "" : address ?? "")

/** Who has a connection, and for how many it's the only one that is on. */
export function peopleOf(accounts: Account[], id: number, others: Inbound[]): { all: number; only: number } {
    const on = new Set(others.filter((inbound) => !inbound.is_disabled).map((inbound) => inbound.id))
    const person = (a: Account) => (a.subscription_id ? `s${a.subscription_id}` : `a${a.id}`)
    const having = new Set(accounts.filter((a) => a.inbound_id === id).map(person))
    const covered = new Set(accounts.filter((a) => on.has(a.inbound_id)).map(person))
    return { all: having.size, only: [...having].filter((p) => !covered.has(p)).length }
}

/** "TCP and UDP". */
export const protoNames = (protos: string[], t: TFunction<"server">) => protos.map((p) => p.toUpperCase()).join(` ${t("dialog.and")} `)

export const portText = ({ state, port, protos, command }: PortNote, t: TFunction<"server">) =>
    t(`firewall.${command ? "unreadable" : state}`, { port, protos: protoNames(protos, t) })

/** Reports come every 5 seconds, so three missed ones mean somebody left. */
const ONLINE_MS = 15_000

/** How many people are on each connection now. */
export function onlineByConnection(accounts: Account[] | undefined, now = Date.now()): Map<number, number> {
    const online = new Map<number, number>()
    for (const { inbound_id, last_activity_at } of accounts ?? []) {
        if (last_activity_at && now - Date.parse(last_activity_at) < ONLINE_MS) online.set(inbound_id, (online.get(inbound_id) ?? 0) + 1)
    }
    return online
}

// ── Templates ────────────────────────────────────────────────────────────

export type TemplateKind = "hysteria2" | "shadowsocks" | "trojan"

export interface Template {
    kind: TemplateKind
    /** A name of its own, the same in every language. */
    remark: string
    /** In the order they are tried. */
    ports: number[]
    protos: ("tcp" | "udp")[]
    needsDomain: boolean
}

export const TEMPLATES: Template[] = [
    { kind: "hysteria2", remark: "Hysteria2", ports: [443, 8443, 9443, 4433], protos: ["udp"], needsDomain: true },
    { kind: "shadowsocks", remark: "Shadowsocks 2022", ports: [8388, 8389, 8488, 9388], protos: ["tcp", "udp"], needsDomain: false },
    { kind: "trojan", remark: "Trojan", ports: [2053, 2083, 2087, 2096], protos: ["tcp"], needsDomain: true },
]

export const TELEGRAM_PORTS = [8444, 8445, 9444, 2443]

export function protosOf({ protocol, network }: Pick<Inbound, "protocol" | "network">): string[] {
    const name = protocol.toLowerCase()
    if (name === "wireguard" || name === "hysteria2") return ["udp"]
    if (["shadowsocks", "socks", "mixed", "dokodemo-door"].includes(name)) return ["tcp", "udp"]
    return ["kcp", "mkcp", "quic"].includes(network) ? ["udp"] : ["tcp"]
}

function listensOn({ port, port_range }: Pick<Inbound, "port" | "port_range">, wanted: number): boolean {
    if (port === wanted) return true
    return (port_range ?? "").split(",").some((part) => {
        const [from, to = from] = part.split("-").map(Number)
        return from > 0 && wanted >= from && wanted <= to
    })
}

/** What has a port already, by its name. Tunnels keep it from both TCP and UDP. */
export function portOwner(port: number, protos: string[], inbounds: Inbound[], tunnels: CoreInbound[], t: TFunction<"server">): string | undefined {
    const tunnel = tunnels.find((one) => one.port === port)
    if (tunnel) return tunnel.protocol === "mtproto" ? t("telegram.title") : tunnel.remark || tunnel.protocol.toUpperCase()
    const inbound = inbounds.find((one) => listensOn(one, port) && protosOf(one).some((proto) => protos.includes(proto)))
    return inbound && nameOf(inbound, t)
}

/** The first port that nothing here uses. The same number is free for UDP while only TCP has it. */
export function freePort(ports: number[], protos: string[], inbounds: Inbound[], tunnels: Pick<CoreInbound, "port">[], tried: number[] = []): number | undefined {
    return ports.find((port) =>
        !tried.includes(port) &&
        !tunnels.some((tunnel) => tunnel.port === port) &&
        !inbounds.some((inbound) => listensOn(inbound, port) && protosOf(inbound).some((proto) => protos.includes(proto))))
}

/** The certificate for a domain, or one for all its neighbours, while it's still good. */
export function certificateFor(domain: string, certificates: SNI[] | undefined, now = Date.now()): SNI | undefined {
    const wildcard = `*.${domain.split(".").slice(1).join(".")}`
    const good = (certificates ?? []).filter((c) => !c.expires_at || c.expires_at.startsWith("0001") || Date.parse(c.expires_at) > now)
    return good.find((c) => c.domain === domain) ?? good.find((c) => c.domain === wildcard)
}

function randomBytes(length: number): Uint8Array {
    return crypto.getRandomValues(new Uint8Array(length))
}

/** Everything a new connection needs, the same as the panel's presets plus what those leave to fill in. */
export function buildConnection(template: Template, port: number, domain: string, certificate?: number): Partial<Inbound> {
    const suffix = [...randomBytes(3)].map((b) => b.toString(16).padStart(2, "0")).join("")
    const base: Partial<Inbound> = {
        tag: `${template.kind}-${port}-${suffix}`,
        remark: template.remark,
        listen: "0.0.0.0",
        port,
        protocol: template.kind,
        network: "tcp",
        security: "none",
        sniffing_settings: { enabled: true, destOverride: ["http", "tls"], metadataOnly: false, routeOnly: false },
    }
    const tls = { serverName: domain, certificates: [{ sniId: certificate, usage: "encipherment" }] }
    switch (template.kind) {
        case "shadowsocks":
            return { ...base, shadowsocks_settings: { method: "2022-blake3-aes-128-gcm", password: btoa(String.fromCharCode(...randomBytes(16))), network: "tcp,udp" } }
        case "hysteria2":
            return { ...base, network: "", security: "tls", tls_settings: { ...tls, alpn: ["h3"] }, hysteria_settings: {} }
        case "trojan":
            return { ...base, security: "tls", tls_settings: { ...tls, alpn: ["h2", "http/1.1"] } }
    }
}
