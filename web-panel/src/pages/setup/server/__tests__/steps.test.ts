import { describe, expect, it } from "vitest"
import { serverEasy, serverNew, serverRunApplying, serverRunDone, serverRunFailed, serverRunIdle } from "@/test/fixtures/setup"
import { cleanDomain, isIPv4, isPublicIPv4, looksLikeDomain } from "../address"
import { NO_ANSWERS, toRequest, type Answers } from "../answers"
import { stepFor } from "../steps"

const addressed: Answers = { ...NO_ANSWERS, kind: "ip", ip: "203.0.113.24", addressDone: true }
const mine: Answers = { ...addressed, run: "server-7" }

describe("stepFor", () => {
    it.each([
        ["starts at the address", null, NO_ANSWERS, "address"],
        ["doesn't know the asked step", "nonsense", addressed, "address"],
        ["needs an address first", "person", NO_ANSWERS, "address"],
        ["needs an address for the review", "review", NO_ANSWERS, "address"],
        ["lets a finished address through", "review", addressed, "review"],
        ["has no domain to fix", "domain", addressed, "address"],
        ["has nothing to apply yet", "apply", addressed, "review"],
        ["keeps a run that got lost", "apply", mine, "apply"],
    ] as const)("%s", (_, asked, answers, step) => {
        expect(stepFor(asked, serverNew, serverRunIdle, answers)).toBe(step)
    })

    it("goes on where another device stopped", () => {
        const view = { ...serverNew, wizard: "in_progress" as const, step: "review" }
        expect(stepFor(null, view, serverRunIdle, addressed)).toBe("review")
        expect(stepFor(null, view, serverRunIdle, NO_ANSWERS)).toBe("address")
    })

    it("stays with a running setup, whoever started it", () => {
        expect(stepFor("address", serverNew, serverRunApplying, NO_ANSWERS)).toBe("apply")
    })

    it("shows the code of its own finished setup only", () => {
        expect(stepFor("review", serverEasy, serverRunDone, mine)).toBe("scan")
        expect(stepFor("connected", serverEasy, serverRunDone, mine)).toBe("connected")
        expect(stepFor("address", serverEasy, serverRunDone, { ...addressed, run: "older" })).toBe("address")
    })

    it("opens a failed setup again, but lets the answers be changed", () => {
        expect(stepFor(null, serverNew, serverRunFailed, mine)).toBe("apply")
        expect(stepFor("review", serverNew, serverRunFailed, mine)).toBe("review")
    })
})

describe("addresses", () => {
    it.each([
        ["https://VPN.Example.com:8443/path", "vpn.example.com"], ["vpn.example.com.", "vpn.example.com"], ["  vpn.example.com ", "vpn.example.com"],
    ])("cleans %s", (typed, domain) => expect(cleanDomain(typed)).toBe(domain))

    it.each(["vpn.example.com", "a-b.example.co", "مثال.example"])("takes %s for a domain", (d) => expect(looksLikeDomain(d)).toBe(true))
    it.each(["vpn", "203.0.113.24", "vpn example.com", "-a.example.com", "example.123", ""])("doesn't take %s for a domain", (d) => expect(looksLikeDomain(d)).toBe(false))

    it("knows an IPv4 address", () => {
        expect(["203.0.113.24", "10.0.0.1"].every(isIPv4)).toBe(true)
        expect(["203.0.113.256", "203.0.113", "01.2.3.4", "::1", ""].some(isIPv4)).toBe(false)
    })
    it("knows which ones people outside can reach", () => {
        expect(isPublicIPv4("203.0.113.24")).toBe(true)
        expect(["10.1.2.3", "192.168.1.1", "172.20.0.1", "100.64.0.1", "169.254.1.1", "127.0.0.1", ""].some(isPublicIPv4)).toBe(false)
    })
})

it("asks for exactly what was answered", () => {
    expect(toRequest({ ...addressed, name: " Sara ", limitGb: 1.5, days: 30, type: "wireguard", port: 51820 })).toEqual({
        address: { kind: "ip", value: "203.0.113.24" },
        person: { name: "Sara", data_limit_bytes: 1_610_612_736, days: 30 },
        connection: { type: "wireguard", port: 51820 },
    })
    expect(toRequest({ ...addressed, kind: "domain", domain: "vpn.example.com" }).address).toEqual({ kind: "domain", value: "vpn.example.com" })
})
