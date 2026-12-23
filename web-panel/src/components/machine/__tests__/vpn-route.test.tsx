import { render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { VpnRoute, type MachineLine, type MachinePort } from ".."
import { ROUTE_BELOW, routeScene, shownVpns, type RouteInput, type RouteVpn } from "../vpn-route-scene"
import type { Art, Mark } from "../scene"

const ports: MachinePort[] = [1, 2, 3, 4].map((id) => ({ id, name: `enp${id}s0`, state: id === 2 ? "works" : "dark" }))
const dish: MachineLine = { id: "dish", port: 2, label: "Starlink", detail: "enp2s0", kind: "foreign", state: "live" }
const second: MachineLine = { id: "lte", port: 3, label: "Mobile", kind: "foreign", state: "live" }
const vpn = (id: number, state: RouteVpn["state"], o: Partial<RouteVpn> = {}): RouteVpn => ({ id, label: `VPN ${id}`, state, over: "dish", ...o })
const input = (o: Partial<RouteInput> = {}): RouteInput => ({ ports, wifi: false, lines: [dish], vpns: [vpn(1, "working")], sites: { label: "Foreign sites", state: "live" }, name: "This router", ...o })
const draw = (o: Partial<RouteInput> = {}, room = 700) => routeScene(input(o), room)
const art = <K extends Art["kind"]>(s: ReturnType<typeof draw>, kind: K) => s.layers.flatMap((l) => ("art" in l ? l.art : [])).filter((a): a is Extract<Art, { kind: K }> => a.kind === kind)
const marks = <K extends Mark["kind"]>(s: ReturnType<typeof draw>, kind: K) => s.marks.filter((m): m is Extract<Mark, { kind: K }> => m.kind === kind)
const wires = (o: Partial<RouteInput>) => art(draw(o), "wire").map((w) => w.state)

afterEach(() => { vi.restoreAllMocks() })

describe("the way to the foreign sites", () => {
    it("is green only where traffic really passes", () => {
        expect(wires({})).toEqual(["live", "live"])
        // a spare is ready, but nothing goes through it
        expect(wires({ vpns: [vpn(1, "outline")] })).toEqual(["idle", "idle"])
        expect(wires({ vpns: [vpn(1, "down")] })).toEqual(["down", "idle"])
        expect(wires({ vpns: [vpn(1, "connecting")] })).toEqual(["checking", "idle"])
        expect(wires({ sites: { label: "Foreign sites", state: "down" } })).toEqual(["live", "idle"])
    })

    it("never shows a VPN working over a line that is down", () => {
        expect(wires({ lines: [{ ...dish, state: "down" }] })).not.toContain("live")
    })

    it("starts at the line each VPN runs over", () => {
        const s = draw({ lines: [dish, second], vpns: [vpn(1, "working"), vpn(2, "working", { over: "lte" })] })
        const [first, other] = marks(s, "node")
        const starts = art(s, "wire").map((w) => w.d.match(/^M([\d.]+) ([\d.]+)/)!.slice(1).map(Number)).filter(([x]) => Math.abs(x - first.x - first.r) < 1)
        expect(starts.map(([, y]) => y).sort((a, b) => a - b)).toEqual([first.y, other.y].sort((a, b) => a - b))
    })

    it("keeps the ones in use when there are more than fit", () => {
        const kept = shownVpns([vpn(1, "outline"), vpn(2, "outline"), vpn(3, "none"), vpn(4, "outline"), vpn(5, "outline"), vpn(6, "working")])
        expect(kept.map((v) => v.id)).toEqual([1, 2, 4, 6])
    })

    it.each([[1, 1], [2, 1], [4, 1], [1, 2], [4, 3]])("fits with %i VPNs over %i lines", (n, m) => {
        const lines = [dish, second, { ...second, id: "third", port: 4 }].slice(0, m)
        for (const room of [ROUTE_BELOW, 728]) {
            const s = draw({ lines, vpns: Array.from({ length: n }, (_, i) => vpn(i + 1, i ? "outline" : "working")) }, room)
            expect(s.w).toBeLessThanOrEqual(room)
            for (const at of [...marks(s, "node"), ...art(s, "shield")]) {
                expect(at.y - at.r).toBeGreaterThanOrEqual(0)
                expect(at.y + at.r).toBeLessThanOrEqual(s.h)
                expect(at.x + at.r).toBeLessThanOrEqual(s.w)
            }
        }
    })

    it("can be drawn before anything is set up", () => {
        const s = draw({ lines: [], vpns: [], sites: { label: "Foreign sites", state: "idle" } })
        expect(art(s, "wire")).toHaveLength(0)
        expect(marks(s, "pill")).toHaveLength(1)
    })
})

describe("in words", () => {
    const roomOf = (px: number) => vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(px)

    it("tells the line, every VPN and the sites", () => {
        roomOf(700)
        render(<VpnRoute {...input({ vpns: [vpn(1, "working", { label: "NasNet VPN", detail: "73 ms" }), vpn(2, "outline", { label: "Frankfurt" })] })} />)
        const said = screen.getByRole("img").getAttribute("aria-label")!
        expect(said).toMatch(/^Drawing of This router\. Starlink, enp2s0: working\. NasNet VPN, 73 ms: working\. Frankfurt: /)
        expect(said).toMatch(/Foreign sites: working\.$/)
        expect(said.match(/: working/g)).toHaveLength(3)
    })

    it("shows the VPN in use, not the first one, on a phone", () => {
        roomOf(358)
        render(<VpnRoute {...input({ vpns: [vpn(1, "down", { label: "NasNet VPN" }), vpn(2, "working", { label: "Frankfurt" })] })} />)
        const said = screen.getByRole("img").getAttribute("aria-label")!
        expect(said).toContain("Frankfurt")
        expect(said).not.toContain("NasNet VPN")
    })
})
