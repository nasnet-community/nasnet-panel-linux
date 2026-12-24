import { afterEach, describe, expect, it } from "vitest"
import i18n from "@/i18n"
import type { HomeVPNView } from "@/lib/types/home-vpn"
import {
    viewAddressChanged, viewFailed, viewLineDown, viewNeedsLogin, viewNoModem, viewOn, viewOwnDomain, viewPortClosed, viewSettingUp, viewStarting, viewSwitchedOff,
    viewVPNDown, viewVPS, viewVPSDown,
} from "@/test/fixtures/home-vpn"
import { peopleWords, vpnServerWords } from "../vpn-server-words"

afterEach(async () => { await i18n.changeLanguage("en") })

describe("vpnServerWords", () => {
    it("tells who is connected and how fast, for both ways", () => {
        const words = { sub: "2 of 3 people connected", end: "Working", more: "5.8 Mb/s", tone: "good" }
        expect(vpnServerWords(viewOn)).toEqual(words)
        expect(vpnServerWords(viewVPS)).toEqual(words)
    })

    it("leaves the speed out while nothing moves", () => {
        const still = { ...viewOn, people: viewOn.people.map((p) => ({ ...p, bits_per_second: 0 })) }
        expect(vpnServerWords(still).more).toBeUndefined()
    })

    it.each<[string, HomeVPNView, object]>([
        ["starting", viewStarting, { sub: "Ready in a moment", end: "Starting", tone: "warn" }],
        ["the VPN is down", viewVPNDown, { sub: "Only domestic sites open", end: "Partly working", tone: "warn" }],
        ["the line is down", viewLineDown, { sub: "Home internet isn’t working", end: "Can’t connect", tone: "bad" }],
        ["the line is gone", { ...viewLineDown, line: null }, { sub: "No home internet right now", end: "Can’t connect", tone: "bad" }],
        ["the VPS is silent", viewVPSDown, { sub: "Waiting for the VPS", end: "Can’t connect", tone: "bad" }],
        ["the modem's port is closed", viewPortClosed, { sub: "Port 443 is closed on your modem", end: "Can’t connect", tone: "bad" }],
        ["the port is closed without a modem", { ...viewNoModem, health: "port_closed" }, { sub: "Port 443 can’t be reached from outside", end: "Can’t connect", tone: "bad" }],
        ["the address changed", viewAddressChanged, { sub: "3 people need a new code", end: "Can’t connect", tone: "bad" }],
        ["the address behind a domain changed", { ...viewOwnDomain, health: "address_changed" }, { sub: "vpn.example.org leads to the old public IP", end: "Can’t connect", tone: "bad" }],
        ["switched off", viewSwitchedOff, { sub: "Nobody can connect from outside", end: "Off", tone: "quiet" }],
        ["being set up", viewSettingUp, { sub: "Goes on by itself", end: "Being set up", tone: "warn" }],
        ["stopped", viewFailed, { sub: "Setup stopped before the end", end: "Not finished", tone: "bad" }],
        ["waiting for a login", viewNeedsLogin, { sub: "Sign in to the VPS again", end: "Waiting for you", tone: "warn" }],
    ])("has words for %s", (_, view, words) => {
        expect(vpnServerWords(view)).toEqual(words)
    })

    it("tells who still has an old code while it works", () => {
        const people = viewOn.people.map((p, i) => ({ ...p, needs_new_code: i === 0 }))
        for (const health of ["working", "address_changed"] as const) {
            expect(vpnServerWords({ ...viewOn, health, people })).toEqual({ sub: "1 person needs a new code", end: "Partly working", tone: "warn" })
        }
    })

    it("is never green for something it doesn't know", () => {
        expect(vpnServerWords({ ...viewOn, health: "a new one" as "working" }).tone).toBe("warn")
        expect(vpnServerWords({ ...viewOn, health: "" }).tone).toBe("warn")
        expect(vpnServerWords({ ...viewOn, state: "a new one" as "on" }).tone).toBe("warn")
    })
})

describe("peopleWords", () => {
    const some = (count: number, connected: number) => peopleWords({ ...viewOn, people: viewOn.people.slice(0, count), connected })

    it("counts people the way one says it", () => {
        expect(some(0, 0)).toBe("Nobody has a code yet")
        expect(some(1, 0)).toBe("1 person, not connected")
        expect(some(1, 1)).toBe("1 person connected")
        expect(some(3, 0)).toBe("3 people, nobody connected")
        expect(some(3, 1)).toBe("1 of 3 people connected")
    })

    it("speaks Persian", async () => {
        await i18n.changeLanguage("fa")
        expect(some(3, 2)).toBe("2 نفر از 3 نفر وصل هستند")
    })
})
