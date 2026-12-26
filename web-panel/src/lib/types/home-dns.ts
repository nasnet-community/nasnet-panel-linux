/** Foreign names go through the VPN, domestic ones over the home internet line. */
export type DNSGroup = "foreign" | "domestic"
/** How a server is asked. */
export type DNSKind = "plain" | "tls" | "https"

export interface DNSProvider {
    id: string
    name: string
    group: DNSGroup
    /** Best first. */
    servers: Partial<Record<DNSKind, string[]>>
    /** Leaves out adult sites. */
    family?: boolean
}

export interface DNSServerState {
    /** The server as it is written in the list, such as https://dns.quad9.net/dns-query. */
    id: string
    /** Set for one that is asked over one card only. */
    if_name?: string
    /** The VPN it belongs to, or the slot of its line. */
    line?: string
    up: boolean
    in_use: boolean
    ms: number
    last_ok?: string
    /** Empty while it works. */
    why?: string
}

export interface DNSRecord {
    id: number
    name: string
    address: string
    enabled: boolean
}

export interface DNSView {
    /** Empty means Automatic. */
    foreign: string[]
    domestic: string[]
    family: boolean
    ad_block: boolean
    auto: Record<DNSGroup, DNSServerState[]>
    /** Asked in this order. The others are all asked at once. */
    auto_ordered?: Partial<Record<DNSGroup, boolean>>
    records: DNSRecord[]
    ads: { names: number; fetched_at?: string; error?: string }
    family_servers: string[]
    providers: DNSProvider[]
    /** The home network is on. */
    home: boolean
    vpn: boolean
}

export interface DNSStatus {
    foreign: DNSServerState[]
    domestic: DNSServerState[]
    /** The one every device asks. */
    resolver_running: boolean
    /** The ones guests and Wi-Fi networks with a type of their own ask. */
    guest_names_down?: boolean
    wifi_names_down?: boolean
    /** No home line works, so domestic names go through the VPN. */
    domestic_over_vpn: boolean
    at: string
}

export interface DNSReply {
    ok: boolean
    /** "ok", "no_name", "no_address" or why it failed. */
    code: string
    addrs: string[]
    ms: number
}

export interface DNSTest {
    name: string
    group: DNSGroup
    /** What a device at home gets. */
    home: DNSReply
    /** The home answers this name itself. */
    own: boolean
    blocked: boolean
    servers: (DNSServerState & { reply: DNSReply })[]
}

export interface DNSServersRequest {
    foreign: string[]
    domestic: string[]
    family: boolean
    confirmed?: boolean
}
