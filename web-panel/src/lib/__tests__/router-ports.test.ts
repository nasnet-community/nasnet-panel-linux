import { describe, expect, it } from "vitest"
import { buildAssignRequest, caveats, freeSlot, linesOf, ROLE_CHOICES, slotHolder, unusedPorts } from "@/lib/router-ports"
import { iface } from "@/test/fixtures/network"

const choice = (value: string) => ROLE_CHOICES.find((c) => c.value === value)!
const domestic = iface({ role: "wan", slot: "domestic" })

describe("who holds a place", () => {
    const rows = [domestic, iface({ id: 2, key: "k2", if_name: "enp2s0" })]

    it("names the port that holds it, by the name a person gave it when there is one", () => {
        expect(slotHolder(rows, "domestic", "k2")).toBe("enp1s0")
        expect(slotHolder([{ ...domestic, label: "Fiber" }], "domestic", "k2")).toBe("Fiber")
    })

    it("leaves a free place open", () => {
        expect(slotHolder(rows, "secondary", "k2")).toBeNull()
    })

    // Otherwise the one that holds it could not keep it.
    it("doesn't count the port that asks", () => {
        expect(slotHolder(rows, "domestic", "k1")).toBeNull()
    })
})

describe("a new line", () => {
    it("goes after the ones in use, so none of them moves", () => {
        expect(freeSlot([], "domestic")).toBe("domestic")
        expect(freeSlot([domestic], "domestic")).toBe("domestic2")
        // a gap in front stays open while there is room behind
        expect(freeSlot([iface({ role: "wan", slot: "domestic2" })], "domestic")).toBe("domestic3")
        expect(freeSlot([iface({ role: "wan", slot: "secondary4" })], "foreign")).toBe("secondary")
    })

    it("has no place once four are in use", () => {
        const four = (["domestic", "domestic2", "domestic3", "domestic4"] as const).map((slot, id) => iface({ id, key: `k${id}`, role: "wan", slot }))
        expect(freeSlot(four, "domestic")).toBeNull()
        expect(freeSlot(four, "foreign")).toBe("secondary")
    })
})

describe("the lists of ports", () => {
    it("puts the line that is used first in front", () => {
        const second = iface({ id: 2, key: "k2", role: "wan", slot: "domestic2" })
        expect(linesOf([second, domestic, iface({ id: 3, role: "wan", slot: "secondary" })], "domestic").map((l) => l.id)).toEqual([1, 2])
    })

    it("offers only ports that are there and that nobody uses", () => {
        const free = iface({ id: 9 })
        expect(unusedPorts([domestic, free, iface({ id: 10, present: false }), iface({ id: 11, assignable: false })])).toEqual([free])
    })
})

describe("what each job means", () => {
    it("says which port the switch goes into, and that there is one", () => {
        expect(choice("lan").note).toMatch(/goes here/)
        expect(choice("lan").note).toMatch(/only one/)
        expect(choice("lan_member").note).toMatch(/same home network/)
    })

    it("says nothing where the name is enough", () => {
        for (const value of ["wan:domestic", "wan:secondary", "unassigned"]) expect(choice(value).note).toBeUndefined()
    })

    // Two boxes that both hand out 192.168.1.x is the common failure.
    it("says before the fact that a backup line needs other addresses", () => {
        for (const n of [2, 3, 4]) expect(choice(`wan:domestic${n}`).note).toMatch(/addresses must differ/)
    })
})

describe("the request for a job", () => {
    const target = iface({ id: 9, if_name: "enp3s0" })

    it("names the port that loses the job", () => {
        expect(buildAssignRequest([iface({ id: 7, role: "lan" }), target], target, choice("lan"))).toMatchObject({ interface_id: 9, role: "lan", evict_id: 7 })
    })

    it("points a second home port at the first one, and takes nobody's job", () => {
        const req = buildAssignRequest([iface({ id: 3, role: "lan" }), target], target, choice("lan_member"))
        expect(req.master_id).toBe(3)
        expect(req.evict_id).toBeUndefined()
    })

    it("names nobody when the job is free", () => {
        expect(buildAssignRequest([target], target, choice("mgmt"))).toEqual({ interface_id: 9, role: "mgmt", slot: "" })
    })

    it("counts each place of a line on its own", () => {
        const second = iface({ id: 2, role: "wan", slot: "secondary" })
        expect(buildAssignRequest([domestic, second, target], target, choice("wan:secondary")).evict_id).toBe(2)
    })
})

describe("what to know about a port", () => {
    const card = iface({ key: "k2", if_name: "wlp3s0", phy: "phy0", source: "wifi_pci" })

    // One radio makes Wi-Fi or joins one, never both.
    it("names the port that already uses the same radio", () => {
        expect(caveats(card, [card, iface({ key: "k3", if_name: "wlp3s0-1", phy: "phy0", role: "wan" })]).join(" ")).toContain("wlp3s0-1")
    })

    it("is quiet when that one has no job, and for wired ports", () => {
        expect(caveats(card, [card, iface({ key: "k3", phy: "phy0" })])).toEqual([])
        expect(caveats(iface(), [iface(), iface({ key: "k9", role: "wan" })])).toEqual([])
    })

    it("warns about a slow USB port and a card without an address of its own", () => {
        expect(caveats(iface({ usb_speed_mbit: 480 }))).toHaveLength(1)
        expect(caveats(iface({ key_kind: "idpath" }))).toHaveLength(1)
    })
})
