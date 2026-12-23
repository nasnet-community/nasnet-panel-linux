import { describe, expect, it } from "vitest"
import { defaultWAN, normalizeWAN, recoveryURL, savedWAN, validateWAN } from "@/lib/wan-config"
import { confirmUrls } from "@/lib/api/network"
import type { WANConfig } from "@/lib/types/network"
import { iface } from "@/test/fixtures/network"

describe("WAN addressing and recovery", () => {
    it("accepts both /31 endpoints and requires explicit on-link /32 gateways", () => {
        const base = { ...defaultWAN("domestic"), method: "static" as const }
        expect(
            validateWAN({ ...base, static_address: "10.0.0.0/31", static_gateway: "10.0.0.1" }),
        ).toEqual({})
        expect(
            validateWAN({ ...base, static_address: "10.0.0.1/31", static_gateway: "10.0.0.0" }),
        ).toEqual({})
        expect(
            validateWAN({ ...base, static_address: "10.0.0.5/32", static_gateway: "10.0.0.1" })
                .gateway,
        ).toBeTruthy()
        expect(
            validateWAN({
                ...base,
                static_address: "10.0.0.5/32",
                static_gateway: "10.0.0.1",
                gateway_on_link: true,
            }),
        ).toEqual({})
    })

    it("clears hidden static fields and custom resolvers on returning to defaults", () => {
        expect(
            normalizeWAN({
                ...defaultWAN("domestic"),
                static_address: "10.0.0.5/32",
                static_gateway: "10.0.0.1",
                gateway_on_link: true,
                dns_servers: ["1.1.1.1"],
            }),
        ).toEqual(defaultWAN("domestic"))
        expect(defaultWAN("secondary").dns_mode).toBe("vpn")
    })

    it("retains the panel path, protocol and port when offering a new address", () => {
        const config = {
            ...defaultWAN("domestic"),
            method: "static" as const,
            static_address: "10.0.0.5/24",
        }
        expect(recoveryURL(config, "https://router.example:8443/panel/router")).toBe(
            "https://10.0.0.5:8443/panel/router",
        )
        expect(
            recoveryURL(
                { ...config, static_address: "invalid/24" },
                "https://router.example/router",
            ),
        ).toBeNull()
        expect(confirmUrls("https://router.example:8443", "", "/panel/")).toEqual([
            "https://router.example:8443/panel/api/v1/network/confirm",
        ])
    })

    it("takes a packet size between the limits, or none", () => {
        const base = defaultWAN("domestic")
        for (const mtu of [0, 1280, 1492, 9000]) expect(validateWAN({ ...base, mtu })).toEqual({})
        for (const mtu of [576, 9001, 1400.5]) expect(validateWAN({ ...base, mtu }).mtu).toMatch(/1280 to 9000/)
    })

    it("takes a MAC address one card can have", () => {
        const base = defaultWAN("domestic")
        for (const mac of ["", "02:11:22:33:44:55", "A4-11-22-33-44-55"]) expect(validateWAN({ ...base, mac })).toEqual({})
        for (const mac of ["02:11:22:33:44", "01:11:22:33:44:55", "00:00:00:00:00:00"]) expect(validateWAN({ ...base, mac }).mac).toBeTruthy()
    })

    it("reads a line that was saved before these two existed", () => {
        const wan = { method: "dhcp4", static_address: "", static_gateway: "", gateway_on_link: false, dns_mode: "default", dns_servers: [] } as unknown as WANConfig
        expect(savedWAN(iface({ wan }), "domestic")).toEqual(defaultWAN("domestic"))
    })
})
