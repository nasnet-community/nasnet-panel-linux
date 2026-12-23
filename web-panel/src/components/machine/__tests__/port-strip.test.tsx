import { fireEvent, render, screen, within } from "@testing-library/react"
import { Globe, House } from "lucide-react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { PortStrip } from ".."
import { MAX_PORTS } from "../geometry"
import { stripPorts, stripScene, type StripPort } from "../port-strip-scene"
import type { Art, Mark } from "../scene"

const port = (id: number, o: Partial<StripPort> = {}): StripPort => ({ id, name: `enp${id}s0`, state: "dark", title: "Not used", ...o })
const line = (id: number, o: Partial<StripPort> = {}) => port(id, { state: "works", title: "Home fiber", detail: "Domestic", use: { side: "in", icon: Globe, state: "live" }, ...o })
const homeOn = (id: number, o: Partial<StripPort> = {}) => port(id, { state: "works", title: "Home network", use: { side: "out", icon: House, state: "live" }, ...o })
const wifi: StripPort = { id: "wifi", name: "wlp5s0", state: "works", title: "Rahimi Home", use: { side: "out", icon: House, state: "live" } }
const draw = (ports: StripPort[], room = 1100, w?: StripPort) => stripScene({ ports, wifi: w, name: "This router" }, room)
const art = <K extends Art["kind"]>(s: ReturnType<typeof draw>, kind: K) => s.layers.flatMap((l) => ("art" in l ? l.art : [])).filter((a): a is Extract<Art, { kind: K }> => a.kind === kind)
const marks = <K extends Mark["kind"]>(s: ReturnType<typeof draw>, kind: K) => s.marks.filter((m): m is Extract<Mark, { kind: K }> => m.kind === kind)

afterEach(() => { vi.restoreAllMocks() })

describe("which ports are drawn", () => {
    it("never leaves out one in use when there are too many", () => {
        const many = Array.from({ length: MAX_PORTS + 2 }, (_, i) => (i === MAX_PORTS + 1 ? line(i + 1) : port(i + 1)))
        const { onBox } = stripPorts(many)
        expect(onBox).toHaveLength(MAX_PORTS)
        expect(onBox.map((p) => p.id)).toContain(MAX_PORTS + 2)
    })

    it("puts an adapter on USB next to the box", () => {
        const { onBox, usb } = stripPorts([line(1), port(9, { usb: true })])
        expect(onBox.map((p) => p.id)).toEqual([1])
        expect(usb.map((p) => p.id)).toEqual([9])
        const s = draw([line(1), port(9, { usb: true, name: "enx1" })])
        const name = marks(s, "portName").find((m) => m.full === "enx1")!
        expect(name.x).toBeGreaterThan(s.strip.x + s.strip.w)
    })
})

describe("the cables", () => {
    it("bring the internet in from above and take home out below", () => {
        const s = draw([line(1), homeOn(2), port(3)])
        const [above, below] = marks(s, "node")
        expect(above.y).toBeLessThan(s.strip.y)
        expect(below.y).toBeGreaterThan(s.strip.y + s.strip.h)
        expect(art(s, "cable")).toHaveLength(2)
    })

    it("only show an end for a cable that nobody uses, and nothing for an empty port", () => {
        const s = draw([port(1, { state: "cable" }), port(2)])
        expect(art(s, "cable")).toHaveLength(0)
        expect(art(s, "stub")).toHaveLength(1)
        expect(art(s, "light").map((l) => l.state)).toEqual(["cable"])
    })

    it("are dotted for a line without a cable, and cut for one that is down", () => {
        const unplugged = art(draw([line(1, { state: "dark", use: { side: "in", icon: Globe, state: "down" } })]), "cable")[0]
        expect(unplugged.state).toBe("idle")
        const down = art(draw([line(1, { use: { side: "in", icon: Globe, state: "down" } })]), "cable")[0]
        expect(down.state).toBe("down")
        expect(down.cut).toBeDefined()
    })

    it("are radio waves for Wi-Fi", () => {
        const s = draw([line(1)], 1100, wifi)
        expect(art(s, "arcs")).toHaveLength(1)
        expect(art(s, "cable")).toHaveLength(1)
    })
})

describe.each([280, 358, 700, 1100])("in %i px", (room) => {
    it.each([1, 3, 4, 6, MAX_PORTS])("fits with %i ports", (n) => {
        const s = draw(Array.from({ length: n }, (_, i) => (i === 0 ? line(1) : i === 1 ? homeOn(2) : port(i + 1))), room, wifi)
        expect(s.w).toBeLessThanOrEqual(room)
        expect(s.strip.x).toBeGreaterThanOrEqual(-0.5)
        expect(s.strip.x + s.strip.w).toBeLessThanOrEqual(room + 0.5)
        for (const m of marks(s, "node")) {
            expect(m.x - m.r).toBeGreaterThanOrEqual(0)
            expect(m.x + m.r).toBeLessThanOrEqual(room)
        }
    })
})

describe("the driver and speed under the names", () => {
    // 11 px of the mono font, a little closer together when tight
    const reach = (m: Extract<Mark, { kind: "portName" }>) => (m.text.length * (m.tight ? 6.1 : 6.6)) / 2

    it.each([[2, 700], [5, 1166], [5, 700], [MAX_PORTS, 1100]])("never run into each other with %i ports in %i px", (n, room) => {
        const s = draw(Array.from({ length: n }, (_, i) => homeOn(i + 1, { tech: i % 2 ? "r8169, 2.5 Gbit/s" : "igb, 1 Gbit/s" })), room, { ...wifi, tech: "mac80211_hwsim" })
        const row = marks(s, "portName").filter((m) => /Gbit|mac80211/.test(m.full)).sort((a, b) => a.x - b.x)
        expect(row).toHaveLength(s.listed ? 0 : n + 1)
        row.slice(1).forEach((m, i) => expect(m.x - reach(m)).toBeGreaterThan(row[i].x + reach(row[i])))
        for (const m of row) expect(m.x + reach(m)).toBeLessThanOrEqual(s.strip.x + s.strip.w)
    })

    it.each([[2, 700], [5, 1166], [5, 700], [MAX_PORTS, 1100]])("leave room for both names of a Wi-Fi from two cards, with %i ports in %i px", (n, room) => {
        const both = "wlp5s0, wlp6s0"
        const s = draw(Array.from({ length: n }, (_, i) => homeOn(i + 1)), room, { ...wifi, name: both })
        const names = marks(s, "portName")
        const own = names.find((m) => m.full === both)!
        const last = names.filter((m) => m !== own).sort((a, b) => b.x - a.x)[0]
        expect(own.x - reach(own)).toBeGreaterThan(last.x + reach(last))
        expect(own.x + reach(own)).toBeLessThanOrEqual(s.strip.x + s.strip.w)
        if (n === 5 && room === 1166) expect(own.text).toBe(both)
    })

    it("are whole in the tooltip when they are cut", () => {
        const s = draw(Array.from({ length: 5 }, (_, i) => homeOn(i + 1, { tech: "igb, 1 Gbit/s" })), 1166, { ...wifi, tech: "mac80211_hwsim" })
        const [cut] = marks(s, "portName").filter((m) => m.full === "mac80211_hwsim")
        expect(cut.text).toMatch(/^mac8.*…$/)
        expect(marks(s, "portName").filter((m) => m.text === "igb, 1 Gbit/s")).toHaveLength(5)
    })
})

describe("in words", () => {
    // jsdom has no layout, so the room is given
    const roomOf = (px: number) => vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(px)

    it("says what every port is for", () => {
        roomOf(1100)
        render(<PortStrip ports={[line(1), port(2)]} />)
        expect(document.querySelector("[aria-label]")!.getAttribute("aria-label")).toBe("The ports on this router. enp1s0: Home fiber, Domestic, working. enp2s0: Not used, no cable.")
    })

    it("lists the ports below the box on a phone, with what can be done with each", () => {
        roomOf(358)
        const use = vi.fn()
        render(<PortStrip ports={[line(1), homeOn(2), port(3, { action: <button onClick={use}>Use</button> }), port(4)]} />)
        const rows = within(screen.getByRole("list")).getAllByRole("listitem")
        expect(rows).toHaveLength(4)
        expect(rows[0]).toHaveTextContent("enp1s0Home fiberDomestic")
        fireEvent.click(within(rows[2]).getByRole("button", { name: "Use" }))
        expect(use).toHaveBeenCalledOnce()
    })

    it("keeps an action usable inside the wide drawing", () => {
        roomOf(1100)
        render(<PortStrip ports={[line(1), port(2, { action: <button>Use enp2s0</button> })]} />)
        expect(screen.getByRole("button", { name: "Use enp2s0" })).toBeInTheDocument()
        expect(screen.queryByRole("list")).not.toBeInTheDocument()
    })
})
