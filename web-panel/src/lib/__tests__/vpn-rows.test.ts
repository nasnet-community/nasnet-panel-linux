import { describe, expect, it } from "vitest"
import { mainRow, serverOf, vpnRows } from "@/lib/vpn-rows"
import type { NetworkOverview, OverviewVPN } from "@/lib/types/setup"
import { frankfurt, nasnetVPN, tunnel, vpnStatus } from "@/test/fixtures/network"
import { overviewWorking } from "@/test/fixtures/setup"

const seen = (id: number, state: OverviewVPN["state"], server = "") => ({ ...overviewWorking.vpns[0], id, state, server })
const overview = (...vpns: OverviewVPN[]): NetworkOverview => ({ ...overviewWorking, vpns })
const own = { ...frankfurt, enabled: true, priority: 0 }
const nasnet = { ...nasnetVPN, priority: 1 }

describe("the VPNs of a router", () => {
    it("lists the ones that are on by their order, then NasNet VPN, then the rest", () => {
        const names = (rows: ReturnType<typeof vpnRows>) => rows.map((r) => r.profile.id)
        expect(names(vpnRows([nasnet, own], {}))).toEqual([2, 1])
        expect(names(vpnRows([{ ...own, id: 5, enabled: false }, own, { ...nasnet, enabled: false }], {}))).toEqual([2, 1, 5])
    })

    it("believes the switch over an overview that is a moment behind", () => {
        const rows = vpnRows([{ ...nasnet, enabled: false }, own], { overview: overview(seen(1, "in_use"), seen(2, "off")) })
        expect(rows.map((r) => [r.profile.id, r.state])).toEqual([[2, "connecting"], [1, "off"]])
    })

    it("puts the tunnel with its own VPN", () => {
        const [first] = vpnRows([own], { status: vpnStatus([tunnel(), tunnel({ profile_id: 2, if_name: "nasnet-wg1" })]) })
        expect(first.tunnel?.if_name).toBe("nasnet-wg1")
    })
})

describe("the one the page talks about", () => {
    it("is what is in use, or else what should be", () => {
        const both = [own, nasnet]
        expect(mainRow(vpnRows(both, { overview: overview(seen(1, "in_use"), seen(2, "down")) }))?.profile.id).toBe(1)
        expect(mainRow(vpnRows(both, { overview: overview(seen(1, "spare"), seen(2, "down")) }))?.profile.id).toBe(2)
        expect(mainRow(vpnRows([{ ...nasnet, enabled: false }], {}))).toBeUndefined()
    })

    it("shows the server that is really used, which NasNet VPN changes by itself", () => {
        const [row] = vpnRows([nasnet], { overview: overview(seen(1, "in_use", "192.0.2.77:443")) })
        expect(serverOf(row)).toBe("192.0.2.77:443")
        expect(serverOf(vpnRows([own], {})[0])).toBe("198.51.100.24:51820")
    })
})
