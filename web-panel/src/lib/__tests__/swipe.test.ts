import { motionValue } from "framer-motion"
import { afterEach, describe, expect, it, vi } from "vitest"
import { settle } from "@/lib/swipe"

const prefersStill = (matches: boolean) => vi.stubGlobal("matchMedia", () => ({ matches }))

describe("settle", () => {
    afterEach(() => vi.unstubAllGlobals())

    it("puts the row in its place at once with reduced motion", () => {
        prefersStill(true)
        const x = motionValue(0)
        settle(x, -192)
        expect(x.get()).toBe(-192)
        expect(x.isAnimating()).toBe(false)
    })

    it("lets it slide there otherwise", () => {
        prefersStill(false)
        const x = motionValue(0)
        settle(x, -192)
        expect(x.get()).toBe(0)
        expect(x.isAnimating()).toBe(true)
        x.stop()
    })
})
