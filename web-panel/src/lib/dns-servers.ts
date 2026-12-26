import type { DNSGroup, DNSKind, DNSProvider } from "@/lib/types/home-dns"

export const MAX_SERVERS = 4
/** The VPN's own server, in a list of foreign ones. */
export const VPN_SERVER = "vpn"

export const kindOfServer = (spec: string): DNSKind => (spec.startsWith("https://") ? "https" : spec.startsWith("tls://") ? "tls" : "plain")

/** The company behind a server, if it is one from the list. */
export const providerOf = (spec: string, group: DNSGroup, providers: DNSProvider[]) =>
    providers.find((p) => p.group === group && Object.values(p.servers).some((list) => list.includes(spec)))

/** What choosing a provider adds: its encrypted server, or two plain ones. */
export function serversOf(provider: DNSProvider, kind: DNSKind): string[] {
    const list = provider.servers[kind]
    return list?.length ? list.slice(0, 2) : (provider.servers.plain ?? []).slice(0, 2)
}

/** Adds without doubles and without going over the limit. */
export function added(list: string[], more: string[]): string[] {
    return [...list, ...more.filter((s) => !list.includes(s))].slice(0, MAX_SERVERS)
}

export const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((s, i) => s === b[i])

/** Moves one server up or down. */
export function shifted(list: string[], at: number, by: -1 | 1): string[] {
    const out = [...list]
    ;[out[at], out[at + by]] = [out[at + by], out[at]]
    return out
}
