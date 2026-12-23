import { describe, expect, it } from "vitest"
import { bandsOf, homeRadio, joinCode, wifiDraft, wifiErrors, wifiRequest } from "@/lib/wifi"
import { radio } from "@/test/fixtures/network"

const config = radio().config!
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
})

describe("the code a phone reads", () => {
    it("escapes what would end a field early", () => {
        expect(joinCode({ ssid: "Rahimi Home", psk: "blue-kettle-42" })).toBe("WIFI:T:WPA;S:Rahimi Home;P:blue-kettle-42;;")
        expect(joinCode({ ssid: 'a;b"c', psk: "x\\y:z,1", hidden: true })).toBe('WIFI:T:WPA;S:a\\;b\\"c;P:x\\\\y\\:z\\,1;H:true;;')
    })
})
