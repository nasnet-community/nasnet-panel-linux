import { describe, expect, it } from "vitest"
import names from "../../../../../../internal/network/domain/testdata/wifi_names.json"
import {
    betterName, byHandConfig, byHandProblems, goodPassword, homeProblem, leases, maskBits, nameTooLong, netOf, netText,
    newName, newNickname, newPassword, overlap, readHome, refusedWord,
} from "../rules"

describe("addresses", () => {
    it("reads a mask in every way people write it", () => {
        expect(["255.255.255.0", "/24", "24", " 255.255.255.0 "].map(maskBits)).toEqual([24, 24, 24, 24])
        expect(["255.0.255.0", "0", "33", "abc", ""].map(maskBits)).toEqual([null, null, null, null, null])
    })

    it("sees when two networks share addresses", () => {
        expect(overlap(netOf("192.168.1.1", 24)!, netOf("192.168.1.200", 24)!)).toBe(true)
        expect(overlap(netOf("10.77.0.1", 24)!, netOf("10.0.0.5", 8)!)).toBe(true)
        expect(overlap(netOf("10.77.0.1", 24)!, netOf("10.78.0.1", 24)!)).toBe(false)
    })

    it("names a network the way people do", () => {
        expect(netText(netOf("192.168.1.34", 24)!)).toBe("192.168.1.x")
        expect(netText(netOf("10.1.2.3", 16)!)).toBe("10.1.0.0/16")
    })
})

describe("an address by hand", () => {
    const good = { address: "192.168.1.34", mask: "255.255.255.0", gateway: "192.168.1.1", dns: "192.168.1.1" }

    it("has nothing against a good one", () => {
        expect(byHandProblems(good)).toEqual({})
        expect(byHandConfig(good, undefined, false)).toMatchObject({
            method: "static", static_address: "192.168.1.34/24", static_gateway: "192.168.1.1", dns_mode: "custom", dns_servers: ["192.168.1.1"],
        })
    })

    it("tells how the gateway has to start", () => {
        expect(byHandProblems({ ...good, gateway: "192.168.2.1" })).toEqual({ gateway: { startsWith: "192.168.1." } })
        expect(byHandProblems({ ...good, mask: "255.255.0.0", gateway: "192.169.1.1" }).gateway).toEqual({ startsWith: "192.168." })
    })

    it("tells an empty field from a wrong one", () => {
        expect(byHandProblems({ ...good, address: "", gateway: "" })).toMatchObject({ address: { empty: true }, gateway: { empty: true } })
        expect(byHandProblems({ ...good, address: "192.168.1" }).address?.text).toBeTruthy()
        expect(byHandProblems({ ...good, dns: "one.one" }).dns?.text).toBeTruthy()
    })

    it("asks the VPN for names on the line that carries it", () => {
        expect(byHandConfig(good, undefined, true)).toMatchObject({ dns_mode: "vpn", dns_servers: [] })
    })
})

describe("the home address", () => {
    it("takes private addresses only", () => {
        expect(["10.77.0.1", "192.168.50.1/24", "172.20.0.1/16"].map(homeProblem)).toEqual([null, null, null])
        expect(["10.77.0", "10.77.0.1/30", "10.77.0.0", "10.77.0.255", "8.8.8.8"].map(homeProblem)).toEqual(["format", "size", "device", "device", "private"])
    })

    it("hands out .100 to .200, and never the router itself", () => {
        expect(leases(readHome("10.77.0.1")!)).toEqual(["10.77.0.100", "10.77.0.200"])
        expect(leases(readHome("10.77.0.150")!)).toEqual(["10.77.0.151", "10.77.0.200"])
        expect(leases(readHome("10.77.0.1/28")!)).toEqual(["10.77.0.2", "10.77.0.14"])
    })
})

describe("the home Wi-Fi", () => {
    it("finds the word that has to go, and a name without it", () => {
        expect(refusedWord("My StarLink")).toEqual({ typed: "StarLink", line: true })
        expect(refusedWord("Home VPN")).toEqual({ typed: "VPN", line: false })
        expect(refusedWord("Rahimi Home")).toBeNull()
        expect(betterName("Starlink Home")).toBe("Home")
        expect(betterName("starlink")).toBe("")
    })

    // The router's own test reads the same list.
    it("refuses the names the router refuses, and no others", () => {
        const said = Object.keys(names.refused).map((name) => [name, refusedWord(name)?.typed])
        expect(Object.fromEntries(said)).toEqual(names.refused)
        expect(names.fine.filter((name) => refusedWord(name))).toEqual([])
    })

    it("takes the right word out", () => {
        expect(betterName("Mustard star")).toBe("Mustard")
        expect(betterName("IranHouse")).toBe("House")
    })

    it("lets a name be that is there already", () => {
        expect(refusedWord(" Home VPN ", ["Den", "Home VPN"])).toBeNull()
        expect(refusedWord("Den VPN", ["Den", "Home VPN"])).toEqual({ typed: "VPN", line: false })
    })

    it("makes up names nobody has to change", () => {
        const made = Array.from({ length: 200 }, newName)
        expect(made.filter((name) => refusedWord(name) || nameTooLong(name) || !/^[A-Z][a-z]+ [A-Z][a-z]+$/.test(name))).toEqual([])
        expect(new Set(made).size).toBeGreaterThan(100)
        expect(betterName("NasNet Home")).toBe("Home")
    })

    it("makes up a nickname for the first person", () => {
        const made = Array.from({ length: 200 }, newNickname)
        expect(made.filter((name) => !/^[A-Z][a-z]+ [A-Z][a-z]+$/.test(name))).toEqual([])
        expect(new Set(made).size).toBeGreaterThan(80)
    })

    it("counts bytes, not letters", () => {
        expect(nameTooLong("a".repeat(32))).toBe(false)
        expect(nameTooLong("خ".repeat(17))).toBe(true)
    })

    it("makes passwords that are allowed and different", () => {
        const made = Array.from({ length: 20 }, newPassword)
        expect(made.every(goodPassword)).toBe(true)
        expect(new Set(made).size).toBe(20)
        // 64 digits are a raw key, and the router can't start with one
        expect(["short", "کلمه عبور خانه", "a".repeat(64), "a".repeat(63)].map(goodPassword)).toEqual([false, false, false, true])
    })
})
