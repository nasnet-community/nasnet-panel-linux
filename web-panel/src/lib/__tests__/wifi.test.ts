import { describe, expect, it } from "vitest"

import { describeRadioTradeoff, signalBars } from "@/lib/api/network"
import type { RadioView } from "@/lib/types/network"

const radio: RadioView = {
    phy: "phy0",
    if_name: "wlp3s0",
    key: "k2",
    interface_id: 2,
    role: "unassigned",
    mode: "",
    supports_ap: true,
    supports_sta: true,
    bands: {
        "2g": [{ number: 6, freq_mhz: 2437, no_ir: false, radar: false, disabled_by_regdomain: false }],
        "5g": [{ number: 36, freq_mhz: 5180, no_ir: false, radar: false, disabled_by_regdomain: false }],
    },
    ax_supported: true,
    sae_supported: true,
    sibling_role: "",
    live: { state: "off", reason: "", network: "" },
}

describe("signal display", () => {
    it("maps dBm to four bars monotonically", () => {
        expect(signalBars(-40)).toBe(4)
        expect(signalBars(-60)).toBeLessThanOrEqual(3)
        expect(signalBars(-90)).toBeLessThanOrEqual(1)
        expect(signalBars(-40)).toBeGreaterThan(signalBars(-90))
    })

    it("never goes below zero or above four", () => {
        expect(signalBars(-200)).toBe(0)
        expect(signalBars(0)).toBe(4)
    })
})

describe("one radio, one role", () => {
    // The consequence has to be stated plainly, not implied by a greyed control
    it("explains the trade-off on a single-radio box", () => {
        const text = describeRadioTradeoff({ ...radio, sibling_role: "" }, 1, 1)
        expect(text).toMatch(/two internet lines, or one line and home Wi-Fi/)
        expect(text).toMatch(/adapter/i)
    })

    it("names the sibling role when one is held", () => {
        const text = describeRadioTradeoff({ ...radio, sibling_role: "wan" }, 2, 1)
        expect(text).toContain("phy0")
        expect(text).toMatch(/never both/i)
    })

    it("says nothing when there is no conflict", () => {
        expect(describeRadioTradeoff(radio, 3, 2)).toBe("")
    })
})
