import { describe, expect, it } from "vitest"
import {
    attachmentLabel,
    groupAddresses,
    isDomesticSlot,
    missingRoleHint,
    roleLabel,
    uncoveredWarnings,
} from "@/lib/network-labels"
import { iface } from "@/test/fixtures/network"

describe("attachmentLabel", () => {
    it("translates the classifier token", () => {
        expect(attachmentLabel("eth_pci")).toBe("PCIe Ethernet")
        expect(attachmentLabel("tether_iphone")).toBe("iPhone tether")
    })

    // A new backend Source should not render as blank.
    it("falls back to the raw token", () => {
        expect(attachmentLabel("eth_thunderbolt")).toBe("eth_thunderbolt")
    })
})

describe("roleLabel", () => {
    it("counts the lines of each kind", () => {
        expect(roleLabel("wan", "domestic")).toBe("Domestic line 1")
        expect(roleLabel("wan", "domestic4")).toBe("Domestic line 4")
        expect(roleLabel("wan", "secondary")).toBe("Line for the VPN 1")
        expect(roleLabel("wan", "secondary4")).toBe("Line for the VPN 4")
    })

    it("uses the job for everything else", () => {
        expect(roleLabel("lan_member", "")).toBe("Home network")
        expect(roleLabel("unassigned", "")).toBe("Not used")
    })
})

describe("isDomesticSlot", () => {
    it("covers every domestic slot and nothing else", () => {
        for (const s of ["domestic", "domestic2", "domestic3", "domestic4"] as const) {
            expect(isDomesticSlot(s)).toBe(true)
        }
        for (const s of ["", "secondary", "secondary4"] as const) {
            expect(isDomesticSlot(s)).toBe(false)
        }
    })
})

describe("groupAddresses", () => {
    it("promotes routable IPv4 over IPv6", () => {
        const g = groupAddresses(["fec0::1/64", "fe80::1/64", "10.0.2.15/24"])
        expect(g.primary).toBe("10.0.2.15/24")
        expect(g.extra).toEqual(["fec0::1/64", "fe80::1/64"])
    })

    it("ranks link-local last", () => {
        const g = groupAddresses(["fe80::1/64", "169.254.3.4/16", "2001:db8::5/64"])
        expect(g.primary).toBe("2001:db8::5/64")
        expect(g.extra).toEqual(["169.254.3.4/16", "fe80::1/64"])
    })

    it("reports no address rather than throwing", () => {
        expect(groupAddresses(null)).toEqual({ primary: null, extra: [] })
        expect(groupAddresses([])).toEqual({ primary: null, extra: [] })
    })
})

describe("missingRoleHint", () => {
    it("asks for a home port while there is none", () => {
        expect(missingRoleHint([iface({ role: "wan", slot: "domestic" })])).toMatch(/home port/)
    })

    it("goes quiet once a port has the home network", () => {
        expect(missingRoleHint([iface({ id: 2, key: "k2", role: "lan" })])).toBeNull()
    })

    // Management is optional, so nagging about it would be noise on a working router.
    it("says nothing about the optional management port", () => {
        expect(missingRoleHint([iface({ role: "lan" })])).toBeNull()
    })
})

describe("uncoveredWarnings", () => {
    it("drops the warnings the page states from state fields", () => {
        expect(
            uncoveredWarnings([
                "network not managed by nasnet yet — assign roles to finish setup",
                "1 uplink(s) assigned — no failover and no split routing",
            ]),
        ).toEqual([])
    })

    it("passes anything else through", () => {
        expect(uncoveredWarnings(["dhcp lease expires in 40s"])).toEqual([
            "dhcp lease expires in 40s",
        ])
    })

    it("tolerates a missing list", () => {
        expect(uncoveredWarnings(undefined)).toEqual([])
    })
})
