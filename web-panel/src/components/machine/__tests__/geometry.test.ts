import { describe, expect, it } from "vitest"
import anchors from "@/assets/machine/anchors.json"
import { arcPath, BOXES, curve, dropPath, leadPath, MAX_PORTS, pathEnds, placeBox, placeUsb, plugIn, PLUGS, SERVERS, stubPath } from "../geometry"
import { pictureNames, pictureUrl } from "../pictures"
import type { BoxSize } from "../types"

const SIZES: BoxSize[] = ["wide", "compact"]
const COUNTS = Array.from({ length: MAX_PORTS }, (_, i) => i + 1)
const cases = SIZES.flatMap((size) => COUNTS.map((count) => ({ size, count })))

describe("anchors", () => {
    it.each(cases)("$size box with $count ports has a place for every port", ({ size, count }) => {
        const box = BOXES[size][count]
        expect(box.ports).toHaveLength(count)
        for (const p of box.ports) {
            expect(p.x - p.w / 2).toBeGreaterThan(box.face.x)
            expect(p.x + p.w / 2).toBeLessThan(box.wifi.x)
            expect(p.y).toBeGreaterThan(box.face.y)
            expect(p.label.y).toBeGreaterThan(p.y + p.h)
            expect(p.label.y).toBeLessThan(box.body.y + box.body.h)
            expect(p.led.y).toBeLessThan(p.y + p.h)
        }
        for (let i = 1; i < count; i++) expect(box.ports[i].x - box.ports[i - 1].x).toBeGreaterThan(box.ports[i].w)
    })

    it("has a light and a dark picture for everything it can ask for", () => {
        const wanted = [
            ...cases.map((c) => `box-${c.count}-${c.size}`),
            ...SIZES.flatMap((s) => [`antennas-${s}`, `usb-${s}`, `plug-up-${s}`, `plug-down-${s}`]),
            ...Object.keys(SERVERS).map((s) => `server-${s}`),
        ]
        for (const name of wanted) {
            expect(pictureUrl(name, "light"), name).toBeTruthy()
            expect(pictureUrl(name, "dark"), name).toBeTruthy()
        }
        expect(pictureNames()).toHaveLength(wanted.length * 2)
    })

    it("keeps the same frame for every number of ports, so a box never jumps", () => {
        for (const size of SIZES) for (const n of COUNTS) expect(BOXES[size][n].body).toEqual(BOXES[size][1].body)
        expect(Object.keys(anchors.box.wide)).toHaveLength(MAX_PORTS)
    })
})

describe("placeBox", () => {
    it("moves and scales every anchor together", () => {
        const at = placeBox({ size: "wide", count: 4, radio: true, x: 100, y: 200 })
        const small = placeBox({ size: "wide", count: 4, radio: true, x: 100, y: 200, k: 0.5 })
        expect(at.body).toMatchObject({ x: 100, y: 200, w: 470, h: 144 })
        expect(at.sockets[1].x - at.sockets[0].x).toBe(68)
        expect(small.sockets[1].x - small.sockets[0].x).toBe(34)
        expect(small.sockets[0].x - 100).toBeCloseTo((at.sockets[0].x - 100) / 2)
    })

    it("adds the antennas only when there is a radio", () => {
        const names = (radio: boolean) => placeBox({ size: "compact", count: 3, radio, x: 0, y: 0 }).pictures.map((p) => p.name)
        expect(names(true)).toEqual(["box-3-compact", "antennas-compact"])
        expect(names(false)).toEqual(["box-3-compact"])
    })

    it.each(cases)("keeps the Wi-Fi sign clear of the last port: $size, $count", ({ size, count }) => {
        const box = placeBox({ size, count, radio: true, x: 0, y: 0 })
        const last = box.sockets[count - 1]
        expect(box.wifi.x - box.wifi.r).toBeGreaterThanOrEqual(last.x + last.w / 2)
        expect(box.wifi.x - box.wifi.r).toBeGreaterThan(last.led.x + 3)
        expect(box.wifi.x + box.wifi.r).toBeLessThan(box.body.w)
    })

    it("never asks for a picture that doesn't exist", () => {
        expect(placeBox({ size: "wide", count: 0, radio: false, x: 0, y: 0 }).pictures[0].name).toBe("box-1-wide")
        expect(placeBox({ size: "wide", count: 20, radio: false, x: 0, y: 0 }).sockets).toHaveLength(MAX_PORTS)
    })
})

describe("cables", () => {
    it.each(cases)("end inside the plug of every port: $size, $count", ({ size, count }) => {
        const box = placeBox({ size, count, radio: true, x: 0, y: 100 })
        for (const socket of box.sockets) {
            const up = plugIn(size, 1, socket, "up")
            const hole = PLUGS[size].up.cable
            expect(up.end.x).toBeCloseTo(socket.x)
            expect(up.end.y).toBeCloseTo(up.picture.y + hole.y - 1.7)
            const drop = pathEnds(dropPath({ x: 40, y: 60 }, up.end))
            expect(drop.from).toEqual({ x: 40, y: 60 })
            expect(drop.to.x).toBeCloseTo(up.end.x, 0)
            expect(drop.to.y).toBeCloseTo(up.end.y, 0)

            const down = plugIn(size, 1, socket, "down")
            const home = pathEnds(leadPath(down.end, socket, box.gap, 6, { x: 120, y: 320 }, 1))
            expect(home.from.x).toBeCloseTo(down.end.x, 0)
            expect(home.from.y).toBeCloseTo(down.end.y, 0)
            expect(home.to).toEqual({ x: 120, y: 320 })
        }
    })

    it("lifts a loose plug out of its port together with the cable", () => {
        const [socket] = placeBox({ size: "wide", count: 4, radio: false, x: 0, y: 0 }).sockets
        const lifted = plugIn("wide", 1, socket, "up", 34)
        const seated = plugIn("wide", 1, socket, "up")
        expect(seated.end.y - lifted.end.y).toBe(34)
        expect(seated.picture.y - lifted.picture.y).toBe(34)
    })

    it("hides the far end of an unclaimed cable behind the box", () => {
        const box = placeBox({ size: "wide", count: 4, radio: false, x: 0, y: 50 })
        const { end } = plugIn("wide", 1, box.sockets[2], "up")
        expect(pathEnds(stubPath(end, box.body, 1).d).to.y).toBeLessThan(box.body.y)
    })

    it("goes round a corner only when the ends are not in line", () => {
        expect(curve({ x: 10, y: 90 }, { x: 10, y: 40 })).toBe("M10 90V40")
        expect(curve({ x: 10, y: 90 }, { x: 60, y: 40 })).toContain("C")
    })

    it("puts the port of a USB adapter level with the ports of the box", () => {
        for (const size of SIZES) {
            const box = placeBox({ size, count: 2, radio: false, x: 0, y: 0 })
            const usb = placeUsb(size, box.body.w + 16, box.sockets[0].y)
            expect(usb.socket.y).toBe(box.sockets[0].y)
            expect(usb.body.x).toBe(box.body.w + 16)
            expect(usb.socket.x).toBeCloseTo(usb.body.x + usb.body.w / 2, 0)
        }
    })

    it("opens the arcs of a radio towards the angle", () => {
        const { from, to } = { from: arcPath(0, 0, 90, 10).slice(1).split("A")[0], to: arcPath(0, 0, 90, 10).split(" 1 ")[1] }
        // 90 is down: both ends are below the source, one on each side
        expect(Number(from.split(" ")[1])).toBeGreaterThan(0)
        expect(Number(from.split(" ")[0])).toBeGreaterThan(0)
        expect(Number(to.split(" ")[0])).toBeLessThan(0)
    })
})
