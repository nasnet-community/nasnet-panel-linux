import type { DNSProvider, DNSServerState, DNSStatus, DNSTest, DNSView } from "@/lib/types/home-dns"

export const providers: DNSProvider[] = [
    { id: "quad9", name: "Quad9", group: "foreign", servers: { plain: ["9.9.9.9", "149.112.112.112"], https: ["https://dns.quad9.net/dns-query"], tls: ["tls://dns.quad9.net"] } },
    { id: "cloudflare", name: "Cloudflare", group: "foreign", servers: { plain: ["1.1.1.1", "1.0.0.1"], https: ["https://cloudflare-dns.com/dns-query"], tls: ["tls://one.one.one.one"] } },
    { id: "cloudflare-family", name: "Cloudflare Family", group: "foreign", family: true, servers: { plain: ["1.1.1.3", "1.0.0.3"], https: ["https://family.cloudflare-dns.com/dns-query"] } },
    { id: "level3", name: "Level3", group: "foreign", servers: { plain: ["4.2.2.1", "4.2.2.2", "4.2.2.3", "4.2.2.4"] } },
    { id: "itc", name: "ITC", group: "domestic", servers: { plain: ["217.218.127.127", "217.218.155.155"] } },
    { id: "shecan", name: "Shecan", group: "domestic", servers: { plain: ["178.22.122.100", "185.51.200.2"] } },
    { id: "google", name: "Google", group: "foreign", servers: { plain: ["8.8.8.8", "8.8.4.4"] } },
]

export const server = (over: Partial<DNSServerState> = {}): DNSServerState => ({ id: "1.1.1.1", if_name: "nasnet-wg0", line: "NasNet VPN", up: true, in_use: true, ms: 74, ...over })
export const lineServer = server({ id: "217.218.127.127", if_name: "enp1s0", line: "domestic", ms: 14 })
/** Automatic, both of a group in use. */
export const autoServers = {
    foreign: [server(), server({ id: "8.8.8.8", ms: 81 })],
    domestic: [lineServer, { ...lineServer, id: "217.218.155.155", ms: 17 }],
}

export const dnsView = (over: Partial<DNSView> = {}): DNSView => ({
    foreign: [], domestic: [], family: false, ad_block: false,
    auto: autoServers, auto_ordered: { foreign: false, domestic: false },
    records: [], ads: { names: 0 }, family_servers: ["https://family.cloudflare-dns.com/dns-query", "1.1.1.3"], providers, home: true, vpn: true, ...over,
})
export const dnsStatus = (over: Partial<DNSStatus> = {}): DNSStatus => ({
    ...autoServers, resolver_running: true, domestic_over_vpn: false, at: "2026-12-25T12:00:00Z", ...over,
})
export const dnsTest = (over: Partial<DNSTest> = {}): DNSTest => ({
    name: "example.com", group: "foreign", own: false, blocked: false,
    home: { ok: true, code: "ok", addrs: ["192.0.2.80"], ms: 78 },
    servers: [{ ...server(), reply: { ok: true, code: "ok", addrs: ["192.0.2.80"], ms: 74 } }], ...over,
})

export const dnsAnswers = {
    "GET /network/dns": dnsView(),
    "GET /network/dns/status": dnsStatus(),
    "POST /network/dns/servers/try": [{ ok: true, code: "ok", addrs: ["192.0.2.80"], ms: 41 }],
    "POST /network/dns/test": dnsTest(),
    "DELETE /network/dns/cache": null,
    "PUT /network/dns/ad-block": null,
    "POST /network/dns/ad-block/refresh": null,
    "POST /network/dns/records": null,
}
