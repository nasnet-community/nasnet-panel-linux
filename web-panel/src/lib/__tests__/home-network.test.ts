import { describe, expect, it } from "vitest"
import { homeDraft, homeErrors, moveHome, sameHome } from "@/lib/home-network"
import { lan } from "@/test/fixtures/network"

const draft = homeDraft(lan)

describe("the home network's address", () => {
    it("takes the range along to a new address", () => {
        expect(moveHome(draft, "192.168.50.1/24")).toMatchObject({ cidr: "192.168.50.1/24", dhcp_range_low: "192.168.50.100", dhcp_range_high: "192.168.50.200" })
    })

    it("leaves the range alone inside the same network, and while the address is half typed", () => {
        for (const cidr of ["10.77.0.254/24", "192.168.", "192.168.50.1/"]) {
            expect(moveHome(draft, cidr)).toEqual({ ...draft, cidr })
        }
    })

    it("keeps a range that wouldn't fit in the smaller network, so the form can say so", () => {
        const next = moveHome(draft, "192.168.50.1/26")
        expect(next.dhcp_range_low).toBe("10.77.0.100")
        expect(homeErrors(next)).toMatchObject({ low: expect.any(String), high: expect.any(String) })
    })

    it("knows when nothing changed", () => {
        expect(sameHome(draft, homeDraft(lan))).toBe(true)
        expect(sameHome(draft, { ...draft, lease_hours: 24 })).toBe(false)
    })
})

describe("what can't be saved", () => {
    const wrong = (over: Partial<typeof draft>) => Object.keys(homeErrors({ ...draft, ...over }))

    it("accepts what is in use", () => {
        expect(homeErrors(draft)).toEqual({})
    })

    it("names the field", () => {
        expect(wrong({ cidr: "10.77.0.0/24" })).toEqual(["address"])
        expect(wrong({ cidr: "hello" })).toEqual(["address"])
        expect(wrong({ dhcp_range_low: "10.78.0.5" })).toEqual(["low"])
        expect(wrong({ dhcp_range_low: "10.77.0.200", dhcp_range_high: "10.77.0.100" })).toEqual(["high"])
        expect(wrong({ lease_hours: 0 })).toEqual(["lease"])
    })

    it("asks for nothing while the home network is off", () => {
        expect(homeErrors({ ...draft, enabled: false, cidr: "" })).toEqual({})
    })
})
