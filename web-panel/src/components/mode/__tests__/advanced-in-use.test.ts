import { describe, expect, it } from "vitest"
import i18n from "@/i18n"
import type { NetworkInterfaceView, VPNProfile, WANConfig } from "@/lib/types/network"
import { FAILOVER_KEY, advancedInUse, type AdvancedState } from "../advanced-in-use"

const t = i18n.getFixedT("en", "layout")

const wan: WANConfig = {
    method: "dhcp4", static_address: "", static_gateway: "", gateway_on_link: false, dns_mode: "default", dns_servers: [],
}
const line = (over: Partial<NetworkInterfaceView>) => ({
    id: 1, if_name: "enp1s0", key: "k1", role: "wan", slot: "domestic", label: "Home fiber", wan, ...over,
}) as NetworkInterfaceView
const vpn = (over: Partial<VPNProfile>) => ({ id: 1, name: "NasNet VPN", enabled: true, priority: 0, ...over }) as VPNProfile

const plain: AdvancedState = {
    interfaces: [line({}), line({ id: 2, if_name: "enp2s0", key: "k2", slot: "secondary", label: "Starlink" })],
    vpns: [vpn({})],
    strategy: "order",
    settings: { [FAILOVER_KEY]: "true" },
}
const titles = (over: Partial<AdvancedState>) => advancedInUse({ ...plain, ...over }, t).map((x) => [x.title, x.detail, x.where])

describe("what stays on when switching to Easy", () => {
    it("is nothing on a router set up by the wizard", () => {
        expect(titles({})).toEqual([])
    })

    it("lists a line's own MTU and MAC", () => {
        expect(titles({ interfaces: [line({ wan: { ...wan, mtu: 1492, mac: "02:00:00:00:00:09" } })] })).toEqual([
            ["Home fiber has its own packet size", "MTU 1492", "WAN"],
            [expect.stringContaining("Home fiber"), "02:00:00:00:00:09", "WAN"],
        ])
    })

    it("lists what the DNS page changed", () => {
        const own = { foreign: ["9.9.9.9"], domestic: [], family: true, ad_block: true, records: [{ id: 1, name: "nas.home", address: "10.77.0.20", enabled: true }, { id: 2, name: "off.home", address: "10.77.0.21", enabled: false }] }
        expect(titles({ dns: own })).toEqual([
            ["Your own DNS servers answer", "9.9.9.9", "DNS"],
            ["Family DNS is on", "Leaves out adult sites", "DNS"],
            ["Ads are blocked", "For every device at home", "DNS"],
            ["1 name of your own at home", "nas.home", "DNS"],
        ])
        expect(titles({ dns: { foreign: [], domestic: [], family: false, ad_block: false, records: [] } })).toEqual([])
    })

    it("lists a VPN kept to a line, but no backup: Easy shows its role", () => {
        const vpns = [vpn({ id: 2, name: "Frankfurt", priority: 1, transport_uplink: "k2" }), vpn({})]
        expect(titles({ vpns })).toEqual([
            ["Frankfurt keeps to one line", "Always over Starlink", "WAN"],
        ])
    })

    it("lists VPNs that share the traffic as one setting", () => {
        expect(titles({ vpns: [vpn({}), vpn({ id: 2, priority: 1 })], strategy: "spread" })).toHaveLength(1)
    })

    it("doesn't guess how VPNs share the work", () => {
        expect(titles({ vpns: [vpn({}), vpn({ id: 2, priority: 1 })], strategy: undefined })).toEqual([])
    })

    it("doesn't count a VPN that is off", () => {
        expect(titles({ vpns: [vpn({}), vpn({ id: 2, priority: 1, enabled: false, transport_uplink: "k2" })] })).toEqual([])
    })

    it("lists failover that was turned off, not one that was never saved", () => {
        expect(titles({ settings: { [FAILOVER_KEY]: "false" } })).toHaveLength(1)
        expect(titles({ settings: {} })).toEqual([])
    })
})
