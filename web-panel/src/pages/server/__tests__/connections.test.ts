import { describe, expect, it } from "vitest"
import type { Account } from "@/lib/api/accounts"
import i18n from "@/i18n"
import type { Inbound } from "@/lib/types"
import type { CoreInbound } from "@/lib/types/cores"
import type { SNI } from "@/lib/types/domains"
import { buildConnection, certificateFor, freePort, kindOf, onlineByConnection, ownAddress, peopleOf, portOwner, TEMPLATES } from "../connections"

const inbound = (over: Partial<Inbound>) => ({ protocol: "vless", network: "tcp", security: "reality", port: 443, ...over }) as Inbound
const [hysteria, shadowsocks, trojan] = TEMPLATES
const NOW = Date.parse("2026-12-22T21:40:00Z")

it("tells the kinds apart", () => {
    expect(kindOf(inbound({}))).toBe("reality")
    expect(kindOf(inbound({ security: "tls" }))).toBe("other")
    expect(kindOf(inbound({ protocol: "WireGuard" }))).toBe("wireguard")
})

it("counts who was there within the last 15 seconds", () => {
    const seen = (inbound_id: number, ago: number) => ({ inbound_id, last_activity_at: new Date(NOW - ago * 1000).toISOString() }) as Account
    const online = onlineByConnection([seen(1, 3), seen(1, 14), seen(1, 40), seen(2, 60), { inbound_id: 3 } as Account], NOW)
    expect([...online]).toEqual([[1, 2]])
})

it("doesn't take the machine itself for an address of its own", () => {
    expect(["vpn.example.com", "127.0.0.1", "localhost", "::1", ""].map((address) => ownAddress(inbound({ address })))).toEqual(["vpn.example.com", "", "", "", ""])
})

it("counts people once, and those who have nothing else that is on", () => {
    const has = (subscription_id: number, inbound_id: number) => ({ id: subscription_id * 10 + inbound_id, subscription_id, inbound_id }) as Account
    const accounts = [has(1, 1), has(1, 1), has(2, 1), has(3, 1), has(2, 2), has(3, 3), has(4, 2)]
    const others = [inbound({ id: 2 }), inbound({ id: 3, is_disabled: true })]
    expect(peopleOf(accounts, 1, others)).toEqual({ all: 3, only: 2 })
    expect(peopleOf(accounts, 9, others)).toEqual({ all: 0, only: 0 })
})

it("names what has a port", () => {
    const t = i18n.getFixedT("en", "server")
    const proxy = { protocol: "mtproto", port: 8444 } as CoreInbound
    expect(portOwner(443, ["tcp"], [inbound({ remark: "Home" })], [proxy], t)).toBe("Home")
    expect(portOwner(443, ["udp"], [inbound({ remark: "Home" })], [proxy], t)).toBeUndefined()
    expect(portOwner(8444, ["udp"], [], [proxy], t)).toBe("Telegram proxy")
})

describe("freePort", () => {
    it("shares 443 between TCP and UDP", () => {
        expect(freePort(hysteria.ports, hysteria.protos, [inbound({})], [])).toBe(443)
        expect(freePort(hysteria.ports, hysteria.protos, [inbound({ network: "kcp" })], [])).toBe(8443)
    })
    it("goes past ports that are in use, in a range, a tunnel's, or were refused", () => {
        expect(freePort(shadowsocks.ports, shadowsocks.protos, [inbound({ port: 8388 })], [])).toBe(8389)
        expect(freePort(shadowsocks.ports, shadowsocks.protos, [inbound({ port: 1, port_range: "80,8300-8400" })], [])).toBe(8488)
        expect(freePort(shadowsocks.ports, shadowsocks.protos, [], [{ port: 8388 }], [8389])).toBe(8488)
        expect(freePort([8388], shadowsocks.protos, [], [], [8388])).toBeUndefined()
    })
})

describe("certificateFor", () => {
    const cert = (id: number, domain: string, expires_at = "2027-03-18T10:00:00Z") => ({ id, domain, expires_at }) as SNI
    it("takes the domain's own, or a wildcard", () => {
        expect(certificateFor("vpn.example.com", [cert(1, "*.example.com"), cert(2, "vpn.example.com")], NOW)?.id).toBe(2)
        expect(certificateFor("vpn.example.com", [cert(1, "*.example.com")], NOW)?.id).toBe(1)
    })
    it("never takes one that ran out or is for another name", () => {
        expect(certificateFor("vpn.example.com", [cert(1, "vpn.example.com", "2026-12-01T00:00:00Z"), cert(2, "example.com")], NOW)).toBeUndefined()
        expect(certificateFor("vpn.example.com", undefined, NOW)).toBeUndefined()
    })
})

describe("buildConnection", () => {
    it("fills in a new key for Shadowsocks every time", () => {
        const [a, b] = [buildConnection(shadowsocks, 8388, ""), buildConnection(shadowsocks, 8388, "")]
        expect(atob(a.shadowsocks_settings!.password!)).toHaveLength(16)
        expect(a.shadowsocks_settings!.password).not.toBe(b.shadowsocks_settings!.password)
        expect(a.tag).not.toBe(b.tag)
        expect(a).toMatchObject({ protocol: "shadowsocks", port: 8388, security: "none", shadowsocks_settings: { method: "2022-blake3-aes-128-gcm", network: "tcp,udp" } })
    })
    it("uses the domain and its certificate", () => {
        expect(buildConnection(trojan, 2053, "vpn.example.com", 3)).toMatchObject({
            protocol: "trojan", network: "tcp", security: "tls", tls_settings: { serverName: "vpn.example.com", certificates: [{ sniId: 3 }] },
        })
        expect(buildConnection(hysteria, 443, "vpn.example.com", 3)).toMatchObject({
            protocol: "hysteria2", network: "", security: "tls", tls_settings: { serverName: "vpn.example.com", alpn: ["h3"] },
        })
    })
})
