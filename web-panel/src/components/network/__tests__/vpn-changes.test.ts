import { describe, expect, it, vi } from "vitest"
import * as api from "@/lib/api/network"
import { deleteVPN, editVPN, namesOf, turnOffVPN, turnOnVPN } from "@/components/network/vpn-changes"
import type { VPNProfile } from "@/lib/types/network"
import { applied, frankfurt, nasnetVPN } from "@/test/fixtures/network"

const nasnet = { ...nasnetVPN, enabled: true }
const own = { ...frankfurt, enabled: false }
const third: VPNProfile = { ...own, id: 3, name: "Oslo" }
const flip = (p: VPNProfile, enabled: boolean): VPNProfile => ({ ...p, enabled })

const ctx = {} as Parameters<ReturnType<typeof turnOnVPN>["steps"][number]>[0]

/** Runs the steps and says what each one asked the router for. */
async function asked(steps: ReturnType<typeof turnOnVPN>["steps"] = []) {
    const calls: string[] = []
    vi.spyOn(api, "swapVPNProfile").mockImplementation(async (id) => { calls.push(`use ${id}`); return { success: true, data: applied() } })
    vi.spyOn(api, "enableVPNProfile").mockImplementation(async (id) => { calls.push(`on ${id}`); return { success: true, data: applied() } })
    vi.spyOn(api, "disableVPNProfile").mockImplementation(async (id) => { calls.push(`off ${id}`); return { success: true, data: applied() } })
    for (const step of steps) await step(ctx)
    vi.restoreAllMocks()
    return calls
}

describe("turning a VPN on", () => {
    it("swaps it in for all the others in Easy, in one change", async () => {
        const change = turnOnVPN(own, { profiles: [nasnet, own, flip(third, true)], strategy: "order", swap: true })
        expect(await asked(change.steps)).toEqual(["use 2"])
        expect(change.what).toContain("instead of NasNet VPN and Oslo")
        expect(change.back).toBe("Otherwise NasNet VPN and Oslo come back by themselves.")
    })

    it("swaps one after the other on an older panel, the new one first", async () => {
        const change = turnOnVPN(own, { profiles: [nasnet, own, flip(third, true)], strategy: "order", swap: true })
        expect(await asked(change.older)).toEqual(["on 2", "off 1", "off 3"])
        expect(change.halfway).toBe("Frankfurt is on, but NasNet VPN and Oslo didn't turn off.")
    })

    it("only turns it on when nothing else is on", async () => {
        const change = turnOnVPN(own, { profiles: [flip(nasnet, false), own], strategy: "order", swap: true })
        expect(await asked(change.steps)).toEqual(["on 2"])
        expect(change.what).toBe("Foreign sites go through it.")
    })

    it.each([["spread", "takes its share"], ["order", "takes over when the primary is down"], ["fastest", "answers fastest"]] as const)("joins the others in Advanced, and says what that means for %s", async (strategy, says) => {
        const change = turnOnVPN(own, { profiles: [nasnet, own], strategy, swap: false })
        expect(await asked(change.steps)).toEqual(["on 2"])
        expect(change.what).toContain(says)
    })

    it("tells the router whether somebody typed CONFIRM", async () => {
        const use = vi.spyOn(api, "swapVPNProfile").mockResolvedValue({ success: true, data: applied() })
        await turnOnVPN(own, { profiles: [nasnet, own], strategy: "order", swap: true }).steps[0]({ confirmed: true, request_id: "r" })
        expect(use).toHaveBeenCalledWith(2, true)
        vi.restoreAllMocks()
    })

    // Another tab was faster: the router says yes and has nothing to do.
    it("takes a yes without a change as done", async () => {
        vi.spyOn(api, "enableVPNProfile").mockResolvedValue({ success: true, data: undefined })
        await expect(turnOnVPN(own, { profiles: [own], strategy: "order", swap: false }).steps[0](ctx)).resolves.toBeNull()
        vi.restoreAllMocks()
    })

    it("passes on what the router says when it refuses", async () => {
        vi.spyOn(api, "enableVPNProfile").mockResolvedValue({ success: false, error: "no line is up" })
        await expect(turnOnVPN(own, { profiles: [own], strategy: "order", swap: false }).steps[0](ctx)).rejects.toThrow("no line is up")
        vi.restoreAllMocks()
    })
})

describe("turning a VPN off", () => {
    it("gives NasNet VPN its place back in Easy", async () => {
        const change = turnOffVPN(flip(own, true), { profiles: [flip(nasnet, false), flip(own, true)], strategy: "order", swap: true })
        expect(await asked(change.steps)).toEqual(["use 1"])
        expect(await asked(change.older)).toEqual(["on 1", "off 2"])
        expect(change.removes).toBeFalsy()
    })

    it("doesn't bring NasNet VPN back in Advanced, and warns that nothing is left", async () => {
        const change = turnOffVPN(flip(own, true), { profiles: [flip(nasnet, false), flip(own, true)], strategy: "order", swap: false })
        expect(await asked(change.steps)).toEqual(["off 2"])
        expect(change.removes).toBe(true)
        expect(change.what).toContain("blocked until you turn one on")
    })

    it("can turn NasNet VPN itself off", async () => {
        const change = turnOffVPN(nasnet, { profiles: [nasnet, own], strategy: "order", swap: true })
        expect(await asked(change.steps)).toEqual(["off 1"])
        expect(change.removes).toBe(true)
    })

    it("can't bring back a NasNet VPN whose config is broken", async () => {
        const change = turnOffVPN(flip(own, true), { profiles: [{ ...flip(nasnet, false), unreadable: "the key is damaged" }, flip(own, true)], strategy: "order", swap: true })
        expect(await asked(change.steps)).toEqual(["off 2"])
    })
})

describe("changing one that is on", () => {
    it("waits to be kept only when the router had to change something", async () => {
        const put = vi.spyOn(api, "updateVPNProfile").mockResolvedValueOnce({ success: true, data: own, apply: applied(5) }).mockResolvedValueOnce({ success: true, data: own, apply: null })
        const change = editVPN(flip(own, true), { name: "Frankfurt", raw: "wireguard://x" })
        await expect(change.steps[0](ctx)).resolves.toMatchObject({ plan_id: 5 })
        await expect(change.steps[0](ctx)).resolves.toBeNull()
        expect(put).toHaveBeenCalledWith(2, { name: "Frankfurt", raw: "wireguard://x" })
        vi.restoreAllMocks()
    })

    it("says who takes over when it is deleted, or that nobody does", () => {
        expect(deleteVPN(nasnet, { profiles: [nasnet, flip({ ...third, priority: 2 }, true), flip(own, true)], strategy: "order" }).what).toContain("go through Frankfurt then")
        expect(deleteVPN(nasnet, { profiles: [nasnet, flip(own, true), flip(third, true)], strategy: "spread" }).what).toContain("go through Frankfurt and Oslo then")
        expect(deleteVPN(flip(own, true), { profiles: [flip(nasnet, false), flip(own, true)], strategy: "order" }).what).toContain("blocked until you turn one on")
    })
})

it("puts names in a sentence", () => {
    expect(namesOf([])).toBe("")
    expect(namesOf([own])).toBe("Frankfurt")
    expect(namesOf([own, nasnet, third])).toBe("Frankfurt, NasNet VPN and Oslo")
})
