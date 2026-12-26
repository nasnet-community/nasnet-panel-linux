import { describe, expect, it } from "vitest"
import { bandsOf, homeBandsOf, homeRadio, homeState, homeTrouble, homeTwin, joinCode, noRoom, roomFor, wifiDraft, wifiErrors, wifiRequest } from "@/lib/wifi"
import { joinedName, splitName } from "@/lib/wifi-names"
import type { AddedWifi, WifiLive } from "@/lib/types/network"
import { radio } from "@/test/fixtures/network"

const config = radio().config!
const open = (number: number, freq_mhz: number) => ({ number, freq_mhz, no_ir: false, radar: false, disabled_by_regdomain: false })
const unused = radio({ phy: "phy1", key: "k8", interface_id: 8, role: "unassigned", mode: "", config: undefined })

describe("the form of the home Wi-Fi", () => {
    // Easy shows two of these fields. The rest must come back as they were.
    it("sends back everything that was set, with an empty password for the stored one", () => {
        expect(wifiRequest(radio(), wifiDraft(radio()))).toEqual({
            interface_id: 5, ssid: "Rahimi Home", psk: "", band: "5g", hidden: true, both_bands: true,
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
        const six = radio({ ap_bands: undefined, bands: { ...radio().bands, "6g": [open(37, 6135)] } })
        expect(homeBandsOf(six)).toEqual(["2g", "5g"])
        expect(wifiDraft({ ...six, config: { ...config, band: "6g" } })).toMatchObject({ band: "2g" })
    })

    it("starts on a band the card can use here", () => {
        expect(wifiDraft({ ...unused, ap_bands: ["5g"] }).band).toBe("5g")
        expect(wifiDraft({ ...unused, ap_bands: undefined, bands: { "5g": [open(36, 5180)] } }).band).toBe("5g")
    })

    it("puts the two names in their places, whichever card comes first", () => {
        const two = radio({ config: { ...config, ssid: "Attic", band: "2g", both_bands: false } })
        const five = radio({ key: "k8", interface_id: 8, config: { ...config, id: 2, ssid: "Garden", band: "5g", both_bands: false } })
        for (const [main, other] of [[two, five], [five, two]]) {
            expect(homeTwin([main, other], main)).toBe(other)
            const draft = wifiDraft(main, other)
            expect(draft).toMatchObject({ both: true, split: true, ssid: "Attic", ssid5g: "Garden", band: main.config!.band })
            expect(wifiRequest(main, draft)).toMatchObject({ interface_id: main.interface_id, both_bands: true, ssid: "Attic", ssid_5g: "Garden" })
        }
        // One of them is out, so only the other can be changed
        expect(wifiDraft({ ...two, can_both_bands: false }, five)).toMatchObject({ both: false, split: false, ssid: "Attic" })
        expect(homeTwin([two, { ...five, config: { ...five.config!, enabled: false } }], two)).toBeUndefined()
        expect(homeTwin([radio(), { ...five, config: { ...five.config!, follows_id: 5 } }], radio())).toBeUndefined()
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

    it("checks both names when each band has one", () => {
        const two = { split: true, both: true, ssid: "Attic", ssid5g: "Garden" }
        expect(wrong(two)).toEqual([])
        expect(wrong({ ...two, ssid5g: "Attic" })).toEqual(["ssid5g"])
        expect(wrong({ ...two, ssid5g: "My VPN" })).toEqual(["ssid5g"])
        expect(wrong({ ...two, split: false, ssid5g: "" })).toEqual([])
    })

    it("refuses a name that tells what the home uses, but not the one it has", () => {
        for (const ssid of ["Nasnet", "Nas-panel", "Starlink 2", "home vpn"]) expect(wrong({ ssid })).toEqual(["ssid"])
        expect(wifiErrors({ ...draft, ssid: "Nasnet" }, true, ["Nasnet"])).toEqual({})
        expect(Object.keys(wifiErrors({ ...draft, ssid: "Guests" }, true, [], ["Guests"]))).toEqual(["ssid"])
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
        expect(homeState(both)).toBe("on")
        expect(homeTrouble(both)).toEqual(["5 GHz isn't working. The Wi-Fi card wlp5s0 isn't plugged in. Plug it back in."])
    })

    it("counts a second name as the home's too, but not one that is off", () => {
        expect(homeState([main, second({ ssid: "Garden", follows_id: 0 })])).toBe("on")
        expect(homeState([main, second({ ssid: "Garden", follows_id: 0, enabled: false })])).toBe("failed")
    })

    it("doesn't call it off or broken when nobody can tell", () => {
        expect(homeState([radio({ live: live("unknown") })])).toBe("unknown")
        expect(homeTrouble([radio({ live: live("unknown") })])).toEqual([])
    })
})

describe("the code a phone reads", () => {
    it("escapes what would end a field early", () => {
        expect(joinCode({ ssid: "Rahimi Home", psk: "blue-kettle-42" })).toBe("WIFI:T:WPA;S:Rahimi Home;P:blue-kettle-42;;")
        expect(joinCode({ ssid: 'a;b"c', psk: "x\\y:z,1", hidden: true })).toBe('WIFI:T:WPA;S:a\\;b\\"c;P:x\\\\y\\:z\\,1;H:true;;')
    })
})

describe("how many networks fit", () => {
    const one = radio({ max_networks: 3, config: { ...config, band: "2g" } })
    const other = radio({ key: "k8", max_networks: 1, config: { ...config, id: 2, follows_id: 5 } })
    const net = (id: number, band: AddedWifi["band"], enabled = true) => ({ id, ssid: `n${id}`, band, enabled, route: "split", hidden: false, guest: false, live: { state: "on", reason: "", network: "" }, on_air: [] }) as AddedWifi
    const left = (radios: Parameters<typeof roomFor>[0], added: AddedWifi[], except?: number) => roomFor(radios, added, except).map((r) => r.left)

    it("counts each card for itself, and not what is off", () => {
        expect(left([one, other], [])).toEqual([2, 0])
        expect(left([one, other], [net(1, "both"), net(2, "5g"), net(3, "2g", false)])).toEqual([1, 0])
        expect(left([one], [net(1, "2g"), net(2, "both")])).toEqual([0])
        expect(left([one], [net(1, "2g"), net(2, "both")], 2)).toEqual([1])
    })

    it("says why there is no room", () => {
        expect(noRoom(roomFor([one, other], []))).toBeNull()
        expect(noRoom(roomFor([other], []))).toMatch(/can send only one name/)
        expect(noRoom(roomFor([one], [net(1, "2g"), net(2, "both")]))).toMatch(/Turn one off to add another/)
        expect(noRoom(roomFor([{ ...one, config: { ...one.config!, enabled: false } }], []))).toMatch(/Turn the home Wi-Fi on/)
    })
})

it("makes two names of one, and finds the one again", () => {
    expect(splitName(" Quiet River ")).toEqual(["Quiet River-2.4G", "Quiet River-5G"])
    expect(joinedName("Quiet River-2.4G", "Quiet River-5G")).toBe("Quiet River")
    expect(joinedName("Attic", "Garden")).toBeNull()
    expect(joinedName("-2.4G", "-5G")).toBeNull()
})
