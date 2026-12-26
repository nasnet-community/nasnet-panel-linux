import { afterEach, describe, expect, it } from "vitest"
import i18n from "@/i18n"
import type { NetworkOverview, OverviewPath } from "@/lib/types/setup"
import { viewAddressChanged, viewNoModem, viewOn, viewOwnDomain, viewPortClosed, viewSettingUp, viewSwitchedOff, viewVPSDown } from "@/test/fixtures/home-vpn"
import {
    NOW, overviewLineDown, overviewNotSetUp, overviewTwoVPNs, overviewVPNDown, overviewWorking,
} from "@/test/fixtures/setup"
import { clock } from "../format"
import { pathWords, routerStory } from "../router-story"

const now = Date.parse(NOW)
const at = (iso: string) => clock(iso)
const paths = (o: NetworkOverview, domestic: Partial<OverviewPath>, foreign: Partial<OverviewPath>): NetworkOverview => ({
    ...o, state: "partly", paths: [{ ...o.paths[0], ...domestic }, { ...o.paths[1], ...foreign }],
})

afterEach(async () => { await i18n.changeLanguage("en") })

describe("routerStory", () => {
    it("says when everything was checked", () => {
        expect(routerStory(overviewWorking, now)).toEqual({ kind: "fine", title: "Everything is working", lead: "Lines and VPN checked 20 seconds ago." })
    })

    it("names the VPN that stopped and when", () => {
        const story = routerStory(overviewVPNDown, now)
        expect(story.kind).toBe("vpn")
        expect(story.lead).toBe(`The NasNet VPN stopped answering at ${at("2026-12-22T21:02:00Z")}. Until it’s back, foreign sites stay blocked.`)
    })

    it("speaks of all of them when none of several answers", () => {
        const o = { ...overviewTwoVPNs, state: "vpn_down" as const, paths: overviewVPNDown.paths, vpns: overviewTwoVPNs.vpns.map((v) => ({ ...v, state: "down" as const })) }
        expect(routerStory(o, now).lead).toMatch(/^None of your VPNs is answering/)
    })

    it("still makes sense without a time", () => {
        const o = paths(overviewVPNDown, {}, { since: null })
        expect(routerStory(o, now).lead).toBe("The NasNet VPN stopped answering. Until it’s back, foreign sites stay blocked.")
    })

    it("blames the line, and says what still opens", () => {
        expect(routerStory(overviewLineDown, now)).toMatchObject({ kind: "line", title: "Domestic sites aren’t opening", lead: `Home fiber stopped working at ${at("2026-12-22T21:10:00Z")}. Foreign sites still open.` })
        const starlink = paths(overviewWorking, {}, { state: "down", since: null })
        expect(routerStory(starlink, now).lead).toBe("Starlink stopped working. Domestic sites still open.")
        expect(routerStory(paths(overviewWorking, { state: "down" }, { state: "down" }), now).title).toBe("There is no internet at home")
    })

    it("offers a VPN when there is none, and waits for one that connects", () => {
        expect(routerStory({ ...paths(overviewWorking, {}, { state: "not_set", vpn: "" }), vpns: [] }, now).kind).toBe("add_vpn")
        const connecting = { ...paths(overviewWorking, {}, { state: "waiting" }), vpns: [{ ...overviewWorking.vpns[0], state: "connecting" as const }] }
        expect(routerStory(connecting, now).lead).toBe("The NasNet VPN is connecting. Domestic sites open already.")
    })

    it("mentions a spare line that is out", () => {
        const o = { ...overviewWorking, state: "partly" as const, lines: [...overviewWorking.lines, { ...overviewWorking.lines[0], if_name: "enp4s0", label: "ADSL", state: "down" as const }] }
        expect(routerStory(o, now)).toMatchObject({ kind: "attention", title: "Sites open, but one line is out" })
    })

    it("doesn't say everything works while the home Wi-Fi doesn't", () => {
        const wifi = (wifi_live: NetworkOverview["home"]["wifi_live"]) => routerStory({ ...overviewWorking, home: { ...overviewWorking.home, wifi_live } }, now)
        expect(wifi({ state: "failed", reason: "not_started", network: "" })).toEqual({ kind: "attention", title: "Home Wi-Fi isn’t working", lead: "It didn’t start. The WIFI tab says what to do." })
        expect(wifi({ state: "failed", reason: "unplugged", network: "" }).lead).toMatch(/isn’t plugged in/)
        for (const state of ["on", "starting", "unknown", "off"] as const) expect(wifi({ state, reason: "", network: "" }).kind).toBe("fine")
    })

    it("asks for the setup first", () => {
        expect(routerStory(overviewNotSetUp, now).kind).toBe("setup")
    })
})

describe("routerStory with a VPN server", () => {
    const story = (view: typeof viewOn) => routerStory(overviewWorking, now, view)

    it("stays the same while people can connect", () => {
        for (const view of [viewOn, viewSwitchedOff, viewSettingUp]) expect(story(view)).toEqual(routerStory(overviewWorking, now))
    })

    it("tells who needs a new code, and since when", () => {
        expect(story(viewAddressChanged)).toEqual({
            kind: "new_codes",
            title: "3 people need a new code",
            lead: `Home internet got a new public IP at ${at("2026-12-22T20:10:00Z")}. QR codes made before that stopped working.`,
        })
        const one = { ...viewAddressChanged, people: viewAddressChanged.people.map((p, i) => ({ ...p, needs_new_code: !i })) }
        expect(story(one).title).toBe("1 person needs a new code")
    })

    it("has nothing to tell once everybody has the new code", () => {
        const people = viewAddressChanged.people.map((p) => ({ ...p, needs_new_code: false }))
        expect(story({ ...viewAddressChanged, people }).kind).toBe("fine")
    })

    it("asks to point an own domain to the new address", () => {
        const moved = story({ ...viewOwnDomain, health: "address_changed", address_changed: viewAddressChanged.address_changed })
        expect(moved).toMatchObject({ kind: "people", title: "Nobody away from home can connect" })
        expect(moved.lead).toMatch(/Point vpn\.example\.org to it, and people keep their codes\.$/)
    })

    it("tells where the port is closed", () => {
        expect(story(viewPortClosed)).toEqual({ kind: "people", title: "Nobody away from home can connect", lead: "Port 443 is closed on your modem. At home everything works." })
        expect(story({ ...viewNoModem, health: "port_closed" }).lead).toMatch(/^Port 443 can’t be reached from outside\./)
    })

    it("tells when the VPS went silent, or leaves the time out", () => {
        expect(story(viewVPSDown).lead).toBe(`The VPS stopped answering at ${at("2026-12-22T21:02:00Z")}. At home everything works.`)
        expect(story({ ...viewVPSDown, vps: { ...viewVPSDown.vps!, since: null } }).lead).toBe("The VPS stopped answering. At home everything works.")
    })

    it("lets the home go first", () => {
        for (const o of [overviewVPNDown, overviewLineDown, overviewNotSetUp]) {
            expect(routerStory(o, now, viewPortClosed)).toEqual(routerStory(o, now))
        }
    })

    it("speaks Persian", async () => {
        await i18n.changeLanguage("fa")
        expect(story(viewAddressChanged).title).toBe("3 نفر به کد تازه نیاز دارند")
        expect(story(viewPortClosed).lead).toBe("پورت 443 روی مودم شما بسته است. در خانه همه چیز کار می کند.")
    })
})

describe("pathWords", () => {
    it("tells the way, the state and the time of an answer", () => {
        expect(pathWords(overviewWorking.paths[1], overviewWorking)).toEqual({ sub: "NasNet VPN over Starlink", end: "Working", more: "74 ms", tone: "good", to: "/wan#vpn" })
        expect(pathWords(overviewVPNDown.paths[1], overviewVPNDown)).toMatchObject({ sub: "Waiting for the NasNet VPN", end: "Blocked", tone: "bad", to: "/wan#vpn" })
        expect(pathWords(overviewLineDown.paths[0], overviewLineDown)).toMatchObject({ sub: "Home fiber isn’t working", tone: "bad", to: "/wan" })
    })

    it("is never green for something nobody checked", () => {
        for (const state of ["waiting", "not_set", "a new one"]) {
            expect(pathWords({ ...overviewWorking.paths[0], state: state as "waiting" }, overviewWorking).tone).not.toBe("good")
        }
    })
})
