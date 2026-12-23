import { duration, hasSpeed, lineSubtitle, memberRole, rungMeaning, sinceLabel, speedLabel } from "@/lib/uplink-detail"
import type { HealthSample, UplinkHealth } from "@/lib/types/health"

function samples(n: number): HealthSample[] {
    return Array.from({ length: n }, (_, i) => ({ unix: i, ok_ratio: 1, rtt_ms: 20 }))
}

function up(over: Partial<UplinkHealth> = {}): UplinkHealth {
    return {
        slot: "domestic",
        if_name: "eth0",
        carrier: "up",
        gateway: "up",
        internet: "up",
        verdict: "up",
        via: "",
        force_state: "",
        degraded: false,
        loss_pct: 0,
        median_rtt_ms: 18,
        targets: [],
        history: samples(20),
        rx_bytes: 0,
        tx_bytes: 0,
        ...over,
    }
}

describe("rung meaning", () => {
    it("says what the carrier rung means, with the speed when known", () => {
        const ctx = { okTargets: 2, totalTargets: 2, speedMbit: 1000 }
        expect(rungMeaning("carrier", "up", ctx)).toBe("Cable connected, 1 Gbit/s")
        expect(rungMeaning("carrier", "up", { ...ctx, speedMbit: undefined })).toBe("Cable connected")
        expect(rungMeaning("carrier", "down", ctx)).toBe("No cable")
        expect(rungMeaning("carrier", "unknown", ctx)).toBe("Not checked yet")
    })

    // Without the address nobody can tell which box is meant.
    it("names the box in front by its address", () => {
        const ctx = { gatewayIP: "10.20.0.1", okTargets: 2, totalTargets: 2 }
        expect(rungMeaning("gateway", "up", ctx)).toBe("10.20.0.1 answers")
        expect(rungMeaning("gateway", "down", ctx)).toBe("10.20.0.1 doesn't answer")
        expect(rungMeaning("gateway", "up", { okTargets: 0, totalTargets: 0 })).toBe(
            "The box in front answers",
        )
    })

    it("counts the checks on the internet rung", () => {
        expect(rungMeaning("internet", "up", { okTargets: 2, totalTargets: 2 })).toBe(
            "2 of 2 checks answered",
        )
        expect(rungMeaning("internet", "down", { okTargets: 1, totalTargets: 2 })).toBe(
            "Only 1 of 2 checks answered",
        )
        expect(rungMeaning("internet", "down", { okTargets: 0, totalTargets: 2 })).toBe(
            "Nothing answered",
        )
    })
})

describe("since", () => {
    it("counts from the last change", () => {
        const now = 1_000_000_000_000
        expect(sinceLabel(up({ since_unix: now / 1000 - 240 }), now)).toBe("For 4 minutes.")
    })

    it("says nothing when the line has never changed", () => {
        expect(sinceLabel(up())).toBeNull()
    })

    it("scales the unit rather than printing 4320 minutes", () => {
        expect(duration(30)).toBe("30 seconds")
        expect(duration(60)).toBe("1 minute")
        expect(duration(3600)).toBe("1 hour")
        expect(duration(3600 * 72)).toBe("3 days")
    })
})

describe("the lines of one kind", () => {
    const names: Record<string, string> = { eth0: "Fiber", eth1: "DSL" }
    const nameOf = (ifName: string) => names[ifName] ?? ifName
    const self = up({ if_name: "eth1", slot: "domestic2", via: "eth0", verdict: "no-internet" })

    it("says where this line's own sites go", () => {
        expect(memberRole(self, self, nameOf)).toBe("Its sites go over Fiber")
        expect(memberRole(self, { ...self, via: "pool" }, nameOf)).toBe("Its sites go over the VPN")
        const fine = up({ if_name: "eth1" })
        expect(memberRole(fine, fine, nameOf)).toBe("In use")
    })

    it("says which one helps out", () => {
        expect(memberRole(self, up({ if_name: "eth0" }), nameOf)).toBe("In use, also for DSL")
    })

    it("explains why another one can't help", () => {
        const other = (verdict: UplinkHealth["verdict"]) => memberRole(self, up({ if_name: "wwan0", slot: "domestic3", verdict }), nameOf)
        expect(other("no-carrier")).toBe("No cable or SIM card")
        expect(other("forced-down")).toBe("You turned it off")
        expect(other("no-internet")).toBe("Can't be used now")
    })

    it("calls a working one that waits ready", () => {
        expect(memberRole(up({ if_name: "eth1" }), up({ if_name: "eth2", slot: "domestic3" }), nameOf)).toBe("Ready to take over")
    })
})

describe("identity", () => {
    it("says what a line is for, and its place only when there are more", () => {
        expect(lineSubtitle("domestic", 1, 0)).toBe("Line for domestic sites")
        expect(lineSubtitle("domestic2", 2, 1)).toBe("Line for domestic sites, number 2 in the order")
        expect(lineSubtitle("secondary", 1, 0)).toBe("Line for the VPN")
        expect(lineSubtitle("secondary2", 2, 2)).toBe("Line for the VPN, number 2 in the order")
    })

    it("scales the link speed label", () => {
        expect(speedLabel(100)).toBe("100 Mbit/s")
        expect(speedLabel(1000)).toBe("1 Gbit/s")
    })

    // A virtio NIC reports -1, which rendered as "-1 Mbit/s".
    it("treats an unreported speed as unknown, not as a number", () => {
        expect(hasSpeed(1000)).toBe(true)
        expect(hasSpeed(-1)).toBe(false)
        expect(hasSpeed(0)).toBe(false)
        expect(hasSpeed(undefined)).toBe(false)
        expect(rungMeaning("carrier", "up", { okTargets: 2, totalTargets: 2, speedMbit: -1 })).toBe(
            "Cable connected",
        )
    })
})
