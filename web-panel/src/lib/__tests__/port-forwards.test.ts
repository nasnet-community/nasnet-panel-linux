import { describe, expect, it } from "vitest"
import { collidesLocally } from "@/lib/api/network"
import type { PortForward } from "@/lib/types/network"

const base: PortForward = {
    id: 1,
    uplink_key: "",
    proto: "tcp",
    dport: 443,
    to_addr: "10.77.0.5",
    to_port: 443,
    comment: "",
    enabled: true,
}

describe("port forwards that clash", () => {
    it("catches an obvious collision client-side before the round trip", () => {
        const existing = [base]
        expect(collidesLocally(existing, { proto: "tcp", dport: 443, uplink_key: "aa" })).toBe(true)
        expect(collidesLocally(existing, { proto: "udp", dport: 443, uplink_key: "aa" })).toBe(false)
        expect(collidesLocally(existing, { proto: "tcp", dport: 8080, uplink_key: "aa" })).toBe(
            false,
        )
    })

    it("ignores disabled rows when checking collisions", () => {
        const existing = [{ ...base, enabled: false }]
        expect(collidesLocally(existing, { proto: "tcp", dport: 443, uplink_key: "aa" })).toBe(false)
    })

    it("does not let a row collide with itself while being edited", () => {
        const existing = [{ ...base, uplink_key: "aa" }]
        expect(
            collidesLocally(existing, { proto: "tcp", dport: 443, uplink_key: "aa", id: 1 }),
        ).toBe(false)
    })
})
