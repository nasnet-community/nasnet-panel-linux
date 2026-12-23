import { beforeEach, describe, expect, it } from "vitest"
import type { WANConfig } from "@/lib/types/network"
import { currentSetup, detectGuess, detectTwoLines, setupRequest, wifiPort } from "@/test/fixtures/setup"
import { NO_ANSWERS, NO_SECRETS, fromRequest, readAnswers, storeAnswers, type Answers, type Secrets } from "../answers"
import { buildModel, stepFor, toRequest, type Known } from "../model"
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
        expect(model(joined, {}, { starlink: "pass" }).steps).toEqual(["choose", "wan", "review"])
        const second = { ...radio, phy: "phy1", if_name: "wlp5s0", interface_id: 6 }
        expect(model(joined, { radios: [radio, second] }, { starlink: "pass" }).card?.interface_id).toBe(6)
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
