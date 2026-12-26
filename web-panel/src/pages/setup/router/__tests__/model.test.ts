import { beforeEach, describe, expect, it } from "vitest"
import type { WANConfig } from "@/lib/types/network"
import type { SetupRequest } from "@/lib/types/setup"
import { currentSetup, detectGuess, detectTwoLines, setupRequest, wifiPort } from "@/test/fixtures/setup"
import { publicIPRequest, vpsRequest } from "@/test/fixtures/home-vpn"
import { NO_ANSWERS, NO_SECRETS, fromRequest, readAnswers, storeAnswers, type Answers, type Secrets, type VPNServerAnswer } from "../answers"
import { buildModel, stepFor, toRequest, type Known } from "../model"
import { rowOf } from "../use-plan"
import { chosen, radio, named } from "./open"

const names = { domestic: "Home internet", starlink: "Starlink" }
const known: Known = { detect: detectTwoLines, settled: detectTwoLines, ports: detectTwoLines.ports, radios: [radio] }
const model = (a: Answers, over: Partial<Known> = {}, s: Partial<Secrets> = {}) => buildModel(a, { ...NO_SECRETS, ...s }, { ...known, ...over }, names)
const joined = chosen({ starlink: { ...NO_ANSWERS.starlink, via: "wifi", join: { ssid: "STARLINK", secure: true } } })

describe("what the answers add up to", () => {
    it("takes what the check found until somebody chooses", () => {
        const m = model(NO_ANSWERS)
        expect(m.setup).toBe("two_lines")
        expect(m.lines.map((l) => [l.id, l.portName, l.problem])).toEqual([["domestic", "enp1s0", null], ["starlink", "enp2s0", null]])
        expect(m.home.ports.map((p) => p.if_name)).toEqual(["enp3s0", "enp4s0"])
        expect(model({ ...NO_ANSWERS, setup: "starlink_only" }).lines.map((l) => l.id)).toEqual(["starlink"])
    })

    it("never puts both lines on one port", () => {
        const m = model({ ...NO_ANSWERS, domestic: { ...NO_ANSWERS.domestic, port: 2 } })
        expect(m.lines.map((l) => [l.portName, l.problem])).toEqual([["enp2s0", null], ["", "port"]])
    })

    it("keeps the home off the networks of the lines", () => {
        const on = (address: string) => ({ ports: detectTwoLines.ports.map((p) => (p.interface_id === 1 ? { ...p, address } : p)) })
        expect(model(chosen()).home.address).toBe("10.77.0.1")
        expect(model(chosen(), on("10.77.0.20")).home.address).toBe("10.78.0.1")
    })

    it("has a WIFI step only with a card that is free for the home", () => {
        expect(model(chosen()).steps).toEqual(["choose", "wan", "wifi", "review"])
        expect(model(chosen(), { radios: [] }).steps).toEqual(["choose", "wan", "review"])
        expect(model(chosen(), { radios: [{ ...radio, supports_ap: false }] }).steps).toEqual(["choose", "wan", "review"])
        // one that is unplugged is listed too, but there is nothing to set up
        expect(model(chosen(), { radios: [{ ...radio, phy: "", supports_ap: false, supports_sta: false }] }).hasRadio).toBe(false)
        expect(model(joined, {}, { starlink: "pass" }).steps).toEqual(["choose", "wan", "review"])
        const second = { ...radio, phy: "phy1", if_name: "wlp5s0", interface_id: 6 }
        expect(model(joined, { radios: [radio, second] }, { starlink: "pass" }).card?.interface_id).toBe(6)
    })

    it("takes the card with 2.4 GHz when only one can make the Wi-Fi", () => {
        const ch = (number: number, freq_mhz: number) => ({ number, freq_mhz, no_ir: false, radar: false, disabled_by_regdomain: false })
        const five = { ...radio, can_both_bands: false, bands: { "5g": [ch(36, 5180)] } }
        const two = { ...five, phy: "phy1", if_name: "wlp5s0", interface_id: 6, bands: { "2g": [ch(6, 2437)] } }
        expect(model(chosen(), { radios: [five, two] }).card?.interface_id).toBe(6)
        expect(model(chosen(), { radios: [{ ...five, mode: "ap" }, two] }).card?.interface_id).toBe(5)
        expect(model(chosen(), { radios: [five] }).card?.interface_id).toBe(5)
    })
})

describe("the VPN server's step", () => {
    const on = (over: Partial<Answers> = {}) => chosen({ vpnServer: { ...NO_ANSWERS.vpnServer, on: true }, ...over })

    it("comes after WIFI, only when it is on and there is a domestic line", () => {
        expect(model(on()).steps).toEqual(["choose", "wan", "wifi", "vpnServer", "review"])
        expect(model(on(), { radios: [] }).steps).toEqual(["choose", "wan", "vpnServer", "review"])
        expect(model(on({ setup: "domestic_only" })).steps).toContain("vpnServer")
        expect(model(on({ setup: "starlink_only" })).steps).not.toContain("vpnServer")
    })

    it("is next without a Wi-Fi card, and passed over when it's off", () => {
        expect(stepFor("wifi", on(), model(on(), { radios: [] }))).toBe("vpnServer")
        expect(stepFor("vpnServer", named(), model(named()))).toBe("review")
    })

    it("fills up answers an older panel kept", () => {
        const { vpnServer: _, ...older } = chosen()
        storeAnswers(older as Answers)
        expect(readAnswers()).toEqual(chosen())
    })
})

describe("the VPN server's answers", () => {
    const server = (over: Partial<VPNServerAnswer>, more: Partial<Answers> = {}) => ({ ...named(), ...more, vpnServer: { ...NO_ANSWERS.vpnServer, on: true, person: "Sara", ...over } })
    const vps = { address: "192.0.2.45", sshPort: 22, user: "root", system: "", port: 443, wanted: 0, takenBy: "" }
    const sent = (a: Answers) => toRequest(a, NO_SECRETS, model(a), "r1").vpn_server

    it("are sent the way the router reads them", () => {
        expect(sent(server({ way: "public_ip" }))).toEqual(publicIPRequest)
        expect(sent(server({ way: "vps", vps, loginId: "login-1" }))).toEqual(vpsRequest)
        expect(sent(server({ way: "public_ip", port: 8443, host: "vpn.example.org", person: " Sara " }))).toEqual({ ...publicIPRequest, port: 8443, host: "vpn.example.org" })
    })

    it("are left out while there is nothing to change", () => {
        expect(sent(named())).toBeUndefined()
        expect(sent(server({}))).toBeUndefined()
        expect(sent(server({ way: "public_ip" }, { setup: "starlink_only" }))).toBeUndefined()
    })

    it("come back from a router that has one, also to turn it off", () => {
        for (const request of [publicIPRequest, vpsRequest]) {
            const a = fromRequest({ ...currentSetup, vpn_server: request }, true)
            // The router still has the VPS it knows, so that one needs no login.
            expect(sent(a)).toEqual(request.vps ? { ...request, vps: { ...request.vps, login_id: "" } } : request)
            expect(sent({ ...a, vpnServer: { ...a.vpnServer, on: false } })?.on).toBe(false)
        }
    })

    it("keep the port of the VPS this router has, but not for another VPS", () => {
        const a = fromRequest({ ...currentSetup, vpn_server: { ...vpsRequest, port: 2053 } }, true)
        const withVPS = (over: Partial<VPNServerAnswer["vps"]>) => ({ ...a, vpnServer: { ...a.vpnServer, loginId: "login-2", vps: { ...a.vpnServer.vps, ...over } } })
        expect(sent(withVPS({ port: 8443 }))?.port).toBe(2053)
        expect(model(withVPS({ port: 8443 })).vpnServer?.port).toBe(2053)
        expect(sent(withVPS({ address: "192.0.2.46", port: 8443 }))?.port).toBe(8443)
    })

    it("lead to the step while something is missing", () => {
        const at = (a: Answers) => stepFor("review", a, model(a))
        expect(at(server({}))).toBe("vpnServer")
        expect(at(server({ way: "public_ip", person: " " }))).toBe("vpnServer")
        expect(at(server({ way: "vps" }))).toBe("vpnServer")
        expect(at(server({ way: "public_ip" }))).toBe("review")
        // A login that ran out is said on the review itself.
        expect(at(server({ way: "vps", vps }))).toBe("review")
        expect(model(server({ way: "vps", vps })).vpnServer?.problem).toBe("login")
    })

    it("go to their own row on the review", () => {
        for (const field of ["vpn_server", "vpn_server.vps.login_id", "vpn_server.port"]) expect(rowOf({ rule: "setup_vpn_server", level: "reject", message: "", field })).toBe("vpnServer")
        expect(rowOf({ rule: "V35", level: "reject", message: "", field: "vpn.text" })).toBe("vpn")
    })
})

describe("stepFor", () => {
    it("goes no further than the answers", () => {
        const at = (asked: "wan" | "wifi" | "review", a: Answers, over?: Partial<Known>) => stepFor(asked, a, model(a, over))
        expect(at("review", NO_ANSWERS)).toBe("choose")
        expect(at("review", named())).toBe("review")
        expect(at("review", chosen())).toBe("wifi")
        expect(at("review", chosen({ wifi: NO_ANSWERS.wifi }))).toBe("wifi")
        expect(at("wifi", chosen(), { radios: [] })).toBe("review")
        expect(at("review", { ...NO_ANSWERS, setup: "two_lines" }, { settled: null, ports: [] })).toBe("wan")
    })
})

describe("toRequest", () => {
    it("writes the answers the way the router reads them", () => {
        const a = chosen()
        expect(toRequest(a, { ...NO_SECRETS, psk: "kettle-orange-47" }, model(a), "r1")).toMatchObject({
            request_id: "r1",
            setup: "two_lines",
            domestic: { interface_id: 1, label: "Home fiber", wan: { method: "dhcp4" } },
            starlink: { interface_id: 2, label: "Starlink", wan: { method: "dhcp4" } },
            home: { interface_ids: [3, 4], cidr: "10.77.0.1/24" },
            wifi: { interface_id: 5, ssid: "Rahimi Home", psk: "kettle-orange-47", both_bands: true },
            vpn: { source: "nasnet" },
            confirmed: false,
        })
    })

    it("keeps two names and one band as they are when the setup runs again", () => {
        const again = (wifi: Partial<NonNullable<SetupRequest["wifi"]>>) => {
            const a = fromRequest({ ...currentSetup, wifi: { ...currentSetup.wifi!, ...wifi } }, true)
            return toRequest(a, NO_SECRETS, model(a), "r1").wifi
        }
        for (const wifi of [
            { ssid: "Attic-2.4G", ssid_5g: "Attic-5G", both_bands: true },
            { ssid: "Attic", ssid_5g: "Garden", both_bands: true },
            { ssid: "Attic", both_bands: true },
            { ssid: "Attic", both_bands: false },
        ]) expect(again(wifi)).toEqual({ interface_id: 5, psk: "", ...wifi })
    })

    it("takes the same name on both bands for one Wi-Fi", () => {
        const a = fromRequest({ ...currentSetup, wifi: { ...currentSetup.wifi!, ssid: "Attic", ssid_5g: "Attic", both_bands: true } }, true)
        expect(a.wifi).toMatchObject({ ssid: "Attic", split: false, ssid5g: "" })
        a.wifi.ssid = "Garden"
        expect(toRequest(a, NO_SECRETS, model(a), "r1").wifi).toEqual({ interface_id: 5, psk: "", ssid: "Garden", both_bands: true })
    })

    it("sends the Wi-Fi a line joins, and no home Wi-Fi without a card", () => {
        const s = { ...NO_SECRETS, starlink: "dish-pass" }
        const a = joined
        const req = toRequest(a, s, buildModel(a, s, { ...known, ports: [...known.ports, wifiPort] }, names), "r1")
        expect(req.starlink).toMatchObject({ interface_id: 5, join: { ssid: "STARLINK", psk: "dish-pass" } })
        expect(req.wifi).toBeNull()
    })

    it("keeps what a set-up line has beside its address", () => {
        const wan = { method: "pppoe", pppoe_username: "u", dns_mode: "custom", dns_servers: ["192.0.2.53"] } as unknown as WANConfig
        const a = fromRequest({ ...currentSetup, domestic: { ...currentSetup.domestic!, wan } }, true)
        expect(toRequest(a, NO_SECRETS, model(a), "r1").domestic?.wan).toEqual(wan)
    })
})

describe("answers in the browser", () => {
    beforeEach(() => sessionStorage.clear())

    it("come back after a reload", () => {
        storeAnswers(chosen())
        expect(readAnswers()).toEqual(chosen())
        sessionStorage.setItem("nasnet-panel.setup.router", "{broken")
        expect(readAnswers()).toBeNull()
    })

    it("take over a set-up router without its passwords", () => {
        const a = fromRequest(currentSetup, true)
        expect(a).toMatchObject({ again: true, setup: "two_lines", home: { ports: [3, 4], address: "10.77.0.1" }, wifi: { ssid: "Rahimi Home", known: true } })
        expect(model(a, { detect: detectGuess, settled: detectGuess }).wifiProblem).toBeNull()
        // The same after a setup nobody finished: the router has no password to keep.
        const lost = fromRequest({ ...setupRequest, wifi: { ...setupRequest.wifi!, psk: "" } }, false)
        expect(model(lost).wifiProblem).toBe("again")
    })
})
