import { afterEach, describe, expect, it } from "vitest"
import i18n from "@/i18n"
import type { HomeVPNView } from "@/lib/types/home-vpn"
import {
    homeRunDoneByHand, homeRunFailed, homeRunHeld, homeRunNeedsLogin, homeRunWorking, homeRunWorkingVPS, PUBLIC_IP, viewAddressChanged, viewByHand, viewFailed,
    viewLineDown, viewNeedsLogin, viewNoModem, viewOn, viewOwnDomain, viewPortClosed, viewSettingUp, viewStarting, viewSwitchedOff, viewVPS, viewVPSDown, VPS_IP,
} from "@/test/fixtures/home-vpn"
import { interfaces } from "@/test/fixtures/network"
import { overviewVPNDown, overviewWorking } from "@/test/fixtures/setup"
import { awayOf, tabDrawing } from "../drawing"
import type { Kind } from "../story"
import type { TabData } from "../types"

afterEach(() => i18n.changeLanguage("en"))

const tab = (over: Partial<TabData> = {}) => tabDrawing({ kind: "working", view: viewOn, overview: overviewWorking, interfaces, phone: false, ...over } as TabData)
const quiet = (view: HomeVPNView): HomeVPNView => ({ ...view, connected: 0, people: view.people.map((p) => ({ ...p, online: false, bits_per_second: 0 })) })

describe("people from outside, on the tab", () => {
    it("say how many are on it and how fast, and where they come in", () => {
        expect(awayOf("working", viewOn)).toEqual({
            via: "modem", state: "live", count: 2, sub: "2 connected, 5.8 Mb/s now", address: PUBLIC_IP, over: "enp1s0",
        })
        expect(awayOf("working", viewVPS)).toMatchObject({ via: "vps", state: "live", address: VPS_IP })
        expect(awayOf("working", viewNoModem).via).toBe("direct")
    })

    it("leave the speed out on a phone and while nothing runs", () => {
        expect(awayOf("working", viewOn, undefined, true).sub).toBeUndefined()
        expect(awayOf("working", quiet(viewOn)).sub).toBeUndefined()
    })

    it("wait until somebody proved that the port is open", () => {
        expect(awayOf("working", quiet(viewByHand)).state).toBe("wait")
        expect(awayOf("working", viewByHand).state).toBe("live")
    })

    it("don't take a domain for the modem's address", () => {
        expect(awayOf("working", viewOwnDomain).address).toBeUndefined()
    })

    it.each<[string, Kind, HomeVPNView, object]>([
        ["the line is down", "line_down", viewLineDown, { state: "down", sub: "can’t connect" }],
        ["the port is closed", "port_closed", viewPortClosed, { state: "down", sub: "can’t connect", viaState: "wait", note: "port 443 is closed" }],
        ["the VPS is silent", "vps_down", viewVPSDown, { state: "idle", sub: "can’t connect", tone: "bad", viaState: "down", note: "doesn’t answer", address: VPS_IP }],
        ["it is off", "switched_off", viewSwitchedOff, { state: "idle", sub: "can’t connect now", answers: false, address: PUBLIC_IP }],
        ["it is off and the VPS is still there", "switched_off", { ...viewVPS, state: "switched_off" }, { state: "idle", answers: true }],
        ["it starts", "starting", viewStarting, { state: "wait", sub: "not yet" }],
    ])("tell that %s", (_, kind, view, want) => {
        expect(awayOf(kind, view)).toMatchObject(want)
    })

    it("don't blame a modem that isn't there", () => {
        const away = awayOf("port_closed", { ...viewNoModem, connected: 0 })
        expect(away).toMatchObject({ via: "direct", state: "down" })
        expect(away.note).toBeUndefined()
    })
})

describe("the way in while it is set up", () => {
    it.each<[string, Kind, HomeVPNView, typeof homeRunHeld, object]>([
        ["the home network comes first", "held", viewSettingUp, homeRunHeld, { via: "modem", state: "wait", sub: "not yet" }],
        ["the modem opened the port", "setting_up", viewSettingUp, homeRunWorking, { state: "wait", sub: "not yet", viaState: "live", note: "port 443 is open" }],
        ["another port than the one still in use", "setting_up", { ...viewOn, state: "setting_up" }, { ...homeRunWorking, port: 8443 }, { viaState: "live", note: "port 8443 is open" }],
        ["the modem said no", "setting_up", viewSettingUp, homeRunDoneByHand, { state: "wait", viaState: "wait", note: "needs a port forward" }],
        ["the VPS let the panel in", "setting_up", viewSettingUp, homeRunWorkingVPS, { via: "vps", state: "wait", viaState: "wait", answers: true }],
        ["the VPS went silent", "failed", viewFailed, homeRunFailed.vps_unreachable, { via: "vps", state: "idle", sub: "not yet", viaState: "down", note: "doesn’t answer" }],
        ["the VPS answers but can't be reached for people", "failed", viewFailed, homeRunFailed.tunnel_down, { via: "vps", state: "idle", answers: true, note: "not connected" }],
        ["something here failed", "failed", viewFailed, homeRunFailed.no_disk, { via: "modem", state: "idle", sub: "not yet" }],
        ["the login is needed again", "needs_login", viewNeedsLogin, homeRunNeedsLogin, { via: "vps", state: "idle", sub: "not yet", answers: false }],
        ["the login was refused", "needs_login", viewNeedsLogin, homeRunFailed.vps_login, { via: "vps", answers: true }],
    ])("shows that %s", (_, kind, view, run, want) => {
        expect(awayOf(kind, view, run)).toMatchObject(want)
    })

    it("never gives the new way the address of the old one", () => {
        expect(awayOf("setting_up", { ...viewSettingUp, way: "public_ip", host: PUBLIC_IP }, homeRunWorkingVPS).address).toBeUndefined()
        expect(awayOf("setting_up", { ...viewVPS, state: "setting_up" }, homeRunWorking).address).toBeUndefined()
    })
})

describe("the way in after the address changed", () => {
    const [sara, reza, mina] = viewAddressChanged.people
    const one: HomeVPNView = { ...viewAddressChanged, connected: 1, people: [{ ...sara, online: true, needs_new_code: false }, reza, mina] }

    it("shows who has the new code and who still calls the old address", () => {
        expect(awayOf("address_changed", one)).toMatchObject({
            state: "live", name: "Sara", sub: "has the new code", note: "new IP 203.0.113.91",
            lost: { name: "Reza and Mina", address: PUBLIC_IP, note: "nobody answers here" },
        })
    })

    it("counts them when there are more names than fit", () => {
        const none = awayOf("address_changed", viewAddressChanged)
        expect(none).toMatchObject({ state: "wait", sub: "nobody has the new code", lost: { name: "3 people" } })
        expect(none.name).toBeUndefined()
        expect(awayOf("address_changed", viewAddressChanged, undefined, true).sub).toBe("have old codes")
    })

    it("leaves nobody behind when all have it, or when a domain keeps the codes", () => {
        expect(awayOf("address_changed", { ...one, people: [one.people[0]] }).lost).toBeUndefined()
        const domain = awayOf("address_changed", { ...viewAddressChanged, host: "vpn.example.org", own_domain: true })
        expect(domain).toMatchObject({ note: "new IP 203.0.113.91" })
        expect(domain.lost).toBeUndefined()
    })

    it("says it in Persian too", async () => {
        await i18n.changeLanguage("fa")
        const away = awayOf("address_changed", one)
        expect(away.sub).toBe("کد تازه را دارد")
        expect(away.lost?.name).toContain(" و ")
    })
})

describe("the rest of the tab's drawing", () => {
    it("tells how quick the VPN is, only while it works", () => {
        expect(tab()!.vpn!.detail).toBe("connected, 74 ms")
        const down = tab({ kind: "vpn_down", overview: overviewVPNDown })!.vpn!
        expect(down.state).not.toBe("working")
        expect(down.detail).not.toMatch(/ms/)
    })

    it("brings in the home only where it tells that home still works", () => {
        expect(tab()!.down).toBeUndefined()
        expect(tab({ kind: "vps_down", view: viewVPSDown })!.down).not.toHaveLength(0)
        expect(tab({ overview: undefined })).toBeNull()
    })

    it("still shows that the Wi-Fi at home is on", () => {
        expect(tab()!.wifiState).toBe("live")
        expect(tab({ overview: { ...overviewWorking, home: { ...overviewWorking.home, wifi_name: "", wifi_live: { state: "off", reason: "", network: "" } } } })!.wifiState).toBe("idle")
    })
})
