import { act, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { fakeMotion, ghosts, lessMotion } from "@/components/motion/__tests__/fake"
import i18n from "@/i18n"
import { RouterDrawing, type MachineLine, type MachinePort, type RouterDrawingProps } from ".."

const ports: MachinePort[] = [1, 2, 3].map((id) => ({ id, name: `enp${id}s0`, state: "works" }))
const fiber = (state: MachineLine["state"]): MachineLine => ({ id: "fiber", port: 1, label: "Home fiber", state, kind: "domestic" })
const drawing = (o: Partial<RouterDrawingProps> = {}) => <RouterDrawing ports={ports} wifi up={[fiber("live")]} paths={{ domestic: { label: "Domestic sites", state: "live" }, foreign: { label: "Foreign sites", state: "live" } }} vpn={{ state: "working", over: 1, label: "NasNet VPN" }} {...o} />
const beams = () => document.querySelectorAll(".mc-beam").length
const lit = () => new Set([...document.querySelectorAll(".mc-beam")].map((b) => b.closest("[data-id]")?.getAttribute("data-id")))

let motion: ReturnType<typeof fakeMotion>
beforeEach(() => { motion = fakeMotion() })
afterEach(async () => {
    motion.stop()
    vi.restoreAllMocks()
    await act(async () => { document.documentElement.classList.remove("dark") })
    await act(() => i18n.changeLanguage("en"))
})

describe("a drawing that changes", () => {
    it("is in its new state at once, in the same drawing", () => {
        const { container, rerender } = render(drawing())
        const stage = container.querySelector(".mc-stage")
        expect(motion.played).toHaveLength(0)
        rerender(drawing({ up: [fiber("down")] }))
        expect(container.querySelector(".mc-stage")).toBe(stage)
        expect(screen.getByRole("img").getAttribute("aria-label")).toContain("Home fiber, on port enp1s0: not working")
        expect(motion.played.length).toBeGreaterThan(0)
        for (const g of ghosts()) expect(g.closest("[aria-hidden=true]")).not.toBeNull()
        act(motion.end)
        expect(ghosts()).toHaveLength(0)
    })

    it("ends like one that was always so", () => {
        const { container, rerender } = render(drawing())
        for (const state of ["down", "live", "idle", "down"] as const) rerender(drawing({ up: [fiber(state)] }))
        act(motion.end)
        const fresh = render(drawing({ up: [fiber("down")] }))
        const plain = (el: Element) => el.innerHTML.replace(/_r_\w+_/g, "id")
        expect(plain(container) === plain(fresh.container)).toBe(true)
    })

    it("doesn't move for another theme or language", async () => {
        render(drawing())
        await act(async () => { document.documentElement.classList.add("dark") })
        await act(() => i18n.changeLanguage("fa"))
        expect(screen.getByText("این روتر")).toBeInTheDocument()
        expect(motion.played).toHaveLength(0)
    })

    it("just changes with less motion", () => {
        lessMotion()
        const { rerender } = render(drawing())
        rerender(drawing({ up: [fiber("down")], celebrate: true }))
        expect(motion.played).toHaveLength(0)
        expect(ghosts()).toHaveLength(0)
    })
})

describe("the moment it works", () => {
    it("runs once, when it is turned on", () => {
        const { rerender } = render(drawing())
        rerender(drawing({ celebrate: true }))
        expect(beams()).toBeGreaterThan(2)
        act(motion.end)
        rerender(drawing({ celebrate: true }))
        expect(beams()).toBe(0)
    })

    it("sends no second light through what was only just turned on", () => {
        const { rerender } = render(drawing({ down: [{ id: "tv", port: 3, label: "TV", state: "checking" }] }))
        const done = drawing({ down: [{ id: "tv", port: 3, label: "TV", state: "live" }] })
        rerender(done)
        rerender({ ...done, props: { ...done.props, celebrate: true } })
        expect(lit()).toContain("cable:up:fiber:0")
        expect([...lit()].filter((id) => id?.startsWith("cable:down"))).toEqual([])
    })

    it("stays calm after a reload", () => {
        const { rerender } = render(drawing({ celebrate: true }))
        rerender(drawing({ celebrate: true }))
        expect(motion.played).toHaveLength(0)
    })

    it("lets the light in from outside, unless the phone isn't there yet", () => {
        const away = { via: "modem" as const, state: "live" as const }
        const { rerender, unmount } = render(drawing({ away }))
        rerender(drawing({ away, celebrate: true }))
        expect(lit()).toContain("away:phone")
        expect(lit()).toContain("away:link")
        unmount()
        const waits = { ...away, state: "wait" as const, viaState: "live" as const }
        const later = render(drawing({ away: waits }))
        later.rerender(drawing({ away: waits, celebrate: true }))
        expect(lit()).not.toContain("away:phone")
        expect(lit()).toContain("away:link")
    })

    it("sends no light through what doesn't work", () => {
        const down = { vpn: { state: "down" as const, over: 1, label: "NasNet VPN" }, paths: { domestic: { label: "Domestic sites", state: "live" as const }, foreign: { label: "Foreign sites", state: "down" as const } } }
        const { rerender } = render(drawing(down))
        rerender(drawing({ ...down, celebrate: true }))
        expect(lit()).toContain("site:domestic")
        expect(lit()).not.toContain("site:foreign")
        expect(lit()).not.toContain("to-vpn")
    })
})
