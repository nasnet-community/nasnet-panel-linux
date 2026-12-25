import { describe, expect, it } from "vitest"
import { bandsOf, homeBandsOf, homeRadio, homeState, homeTrouble, joinCode, wifiDraft, wifiErrors, wifiRequest } from "@/lib/wifi"
import type { WifiLive } from "@/lib/types/network"
import { radio } from "@/test/fixtures/network"

const config = radio().config!
const open = (number: number, freq_mhz: number) => ({ number, freq_mhz, no_ir: false, radar: false, disabled_by_regdomain: false })
const unused = radio({ phy: "phy1", key: "k8", interface_id: 8, role: "unassigned", mode: "", config: undefined })

describe("the form of the home Wi-Fi", () => {
    // Easy shows two of these fields. The rest must come back as they were.
    it("sends back everything that was set, with an empty password for the stored one", () => {
        expect(wifiRequest(radio(), wifiDraft(radio()))).toEqual({
            interface_id: 5, ssid: "Rahimi Home", psk: "", country_code: "DE", band: "5g", channel: 36, hidden: true, both_bands: true,
        })
    })

    it("starts with one name on both bands when two cards can do it, and never otherwise", () => {
        expect(wifiDraft(unused).both).toBe(true)
        expect(wifiDraft({ ...unused, can_both_bands: false }).both).toBe(false)
        expect(wifiDraft(radio({ config: { ...config, both_bands: false } })).both).toBe(false)
    })

    it("doesn't take the network a card joined for the home's own", () => {
        expect(wifiDraft(radio({ mode: "station", config: { ...config, ssid: "Neighbour" } })).ssid).toBe("")
    })

    it("offers only bands the card has", () => {
        expect(bandsOf(radio())).toEqual(["2g", "5g"])
        expect(bandsOf(radio({ bands: { "2g": [], "5g": [] } }))).toEqual([])
    })

    it("never makes the home Wi-Fi on 6 GHz, but keeps the card's other bands", () => {
        const six = radio({ bands: { ...radio().bands, "6g": [open(37, 6135)] } })
        expect(homeBandsOf(six)).toEqual(["2g", "5g"])
        expect(wifiDraft({ ...six, config: { ...config, band: "6g", channel: 37 } })).toMatchObject({ band: "2g", channel: 0 })
    })

    it("starts on a band the card has and the country allows", () => {
        expect(wifiDraft({ ...unused, bands: { "5g": [open(36, 5180)] } }).band).toBe("5g")
        expect(wifiDraft({ ...unused, bands: { "2g": [{ ...open(6, 2437), no_ir: true }], "5g": [open(36, 5180)] } }).band).toBe("5g")
    })

    // Easy shows no country, so one it can't send back would block the button for good
    it("takes 00, 98 and 99 for no country at all", () => {
        for (const code of ["", "00", "98", "99"]) {
            const draft = wifiDraft({ ...unused, country_code: code, country_code_set: false })
            expect(draft.country).toBe("")
            expect(wifiErrors({ ...draft, ssid: "Garden", psk: "blue-kettle-42" }, false)).toEqual({})
        }
        expect(wifiDraft(radio({ config: { ...config, country_code: "98" } })).country).toBe("DE")
        expect(wifiDraft(radio({ config: { ...config, country_code: "de" } })).country).toBe("DE")
    })

    it("drops a saved channel that isn't allowed, once the router knows", () => {
        const closed = { "5g": [open(40, 5200), { ...open(36, 5180), radar: true }] }
        expect(wifiDraft(radio({ bands: closed })).channel).toBe(0)
        expect(wifiDraft(radio({ bands: closed, country_code: "00", country_code_set: false })).channel).toBe(36)
    })
})

describe("what can't be saved", () => {
    const draft = wifiDraft(radio())
    const wrong = (over: Partial<typeof draft>, stored = true) => Object.keys(wifiErrors({ ...draft, ...over }, stored))

    it("counts a name in bytes, as Wi-Fi does", () => {
        expect(wrong({ ssid: "خانه رحیمی" })).toEqual([])
        expect(wrong({ ssid: "خانه خانواده رحیمی" })).toEqual(["ssid"])
        expect(wrong({ ssid: "  " })).toEqual(["ssid"])
    })

    it("needs a password when none is stored", () => {
        expect(wrong({})).toEqual([])
        expect(wrong({}, false)).toEqual(["psk"])
        expect(wrong({ psk: "short" })).toEqual(["psk"])
        expect(wrong({ psk: "long enough" }, false)).toEqual([])
        expect(wrong({ psk: "ab".repeat(32) })).toEqual(["psk"])
        expect(wrong({ psk: "گذرواژه خانه" })).toEqual(["psk"])
    })

    it("wants two letters for the country", () => {
        expect(wrong({ country: "Germany" })).toEqual(["country"])
    })
})

describe("which card makes the home Wi-Fi", () => {
    it("takes the one that is on, not the one that follows it", () => {
        const follows = radio({ key: "k8", config: { ...config, id: 2, follows_id: 5 } })
        expect(homeRadio([follows, radio()])?.key).toBe("k5")
    })

    it("offers a free card, but not one whose radio is taken", () => {
        expect(homeRadio([radio({ mode: "station" }), unused])?.key).toBe("k8")
        expect(homeRadio([{ ...unused, sibling_role: "wan" }])).toBeUndefined()
    })

    it("keeps the one that is unplugged, and waits for a new one until it can be used", () => {
        const gone = radio({ phy: "", supports_ap: false, bands: {}, live: { state: "failed", reason: "unplugged", network: "" } })
        expect(homeRadio([unused, gone])?.key).toBe("k5")
        expect(homeRadio([{ ...unused, interface_id: 0, key: "" }])).toBeUndefined()
    })
})

describe("how the home Wi-Fi is", () => {
    const live = (state: WifiLive["state"], reason: WifiLive["reason"] = "") => ({ state, reason, network: "" })
    const main = radio({ live: live("failed", "unplugged") })
    const second = (over: Partial<typeof config>, is = live("on")) => radio({ key: "k8", config: { ...config, id: 2, band: "2g", follows_id: 1, ...over }, live: is })

    it("works when one of its two cards does, and says which doesn't", () => {
        const both = [main, second({})]
        expect(homeState(both, main)).toBe("on")
        expect(homeTrouble(both, main)).toEqual(["5 GHz isn't working. The Wi-Fi card wlp5s0 isn't plugged in. Plug it back in."])
    })

    it("doesn't take another Wi-Fi for it", () => {
        expect(homeState([main, second({ ssid: "Garden", follows_id: 0 })], main)).toBe("failed")
    })

    it("doesn't call it off or broken when nobody can tell", () => {
        expect(homeState([radio({ live: live("unknown") })], main)).toBe("unknown")
        expect(homeTrouble([radio({ live: live("unknown") })], main)).toEqual([])
    })
})

describe("the code a phone reads", () => {
    it("escapes what would end a field early", () => {
        expect(joinCode({ ssid: "Rahimi Home", psk: "blue-kettle-42" })).toBe("WIFI:T:WPA;S:Rahimi Home;P:blue-kettle-42;;")
        expect(joinCode({ ssid: 'a;b"c', psk: "x\\y:z,1", hidden: true })).toBe('WIFI:T:WPA;S:a\\;b\\"c;P:x\\\\y\\:z\\,1;H:true;;')
    })
})
