import { describe, expect, it } from "vitest"
import { INBOUND_PRESETS } from "./inbound-presets"

describe("inbound templates", () => {
    // Nobody can connect with Vision over XHTTP unless VLESS encryption is on.
    it("only use the Vision flow where it works", () => {
        const withVision = INBOUND_PRESETS.filter((p) => p.defaults.vless_settings?.flow)
        expect(withVision.map((p) => p.id)).toContain("vless-tcp-reality-vision")
        for (const p of withVision) {
            expect([p.id, p.defaults.network]).toEqual([p.id, "tcp"])
        }
        const xhttp = INBOUND_PRESETS.find((p) => p.id === "vless-xhttp-reality")
        expect(xhttp?.defaults.security).toBe("reality")
        expect(xhttp?.tokens).not.toContain("vision")
    })
})
