import { describe, expect, it } from "vitest"
import { portNames, shortNames } from "../names"

describe("port names", () => {
    const enp = (n: number) => Array.from({ length: n }, (_, i) => `enp${i + 1}s0`)

    it("stay whole while they fit", () => {
        expect(portNames(enp(4), 68)).toEqual({ names: enp(4), tight: false })
        expect(portNames(enp(7), 45)).toEqual({ names: enp(7), tight: true })
    })

    it("lose what they have in common when they don't", () => {
        expect(portNames(enp(8), 40).names).toEqual(["1s0", "2s0", "3s0", "4s0", "5s0", "6s0", "7s0", "8s0"])
    })

    it("never cut into a number", () => {
        expect(shortNames(["enp10s0", "enp11s0"])).toEqual(["10s0", "11s0"])
        expect(shortNames(["enp1s0f0", "enp1s0f1"])).toEqual(["f0", "f1"])
        expect(shortNames(["eth0", "eth1"])).toEqual(["eth0", "eth1"])
    })

    it("show where a middle part is left out", () => {
        const names = [0, 1, 2, 3].flatMap((f) => [`enp1s0f${f}`, `enp2s0f${f}`])
        expect(portNames(names, 32).names).toContain("2…f3")
        expect(new Set(portNames(names, 32).names).size).toBe(8)
    })

    it("cut a single long name in its middle and leave short ones alone", () => {
        expect(portNames(["enx00e04c680001"], 70).names[0]).toMatch(/^enx.*….*0001$/)
        expect(portNames(["eth0"], 40).names).toEqual(["eth0"])
        expect(portNames([], 40).names).toEqual([])
    })
})
