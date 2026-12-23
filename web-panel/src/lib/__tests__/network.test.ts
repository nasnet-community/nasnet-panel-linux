import { describe, expect, it, vi, beforeEach, afterEach } from "vitest"
import { ApiError } from "@/lib/api"
import { verdictSeverity, remainingSeconds, confirmUrls, confirmWithFallback, secondsToConfirm } from "@/lib/api/network"
import { answerApi } from "@/test/answers"
import { routerEasy } from "@/test/fixtures/setup"

describe("verdict handling", () => {
    it("ranks reject above confirm above warn", () => {
        expect(verdictSeverity("reject")).toBeGreaterThan(verdictSeverity("confirm"))
        expect(verdictSeverity("confirm")).toBeGreaterThan(verdictSeverity("warn"))
    })
})

describe("confirm window", () => {
    beforeEach(() => vi.useFakeTimers())
    afterEach(() => vi.useRealTimers())

    it("counts down from the server deadline and never goes negative", () => {
        vi.setSystemTime(new Date(1_800_000_000_000))
        expect(remainingSeconds(1_800_000_090)).toBe(90)
        vi.setSystemTime(new Date(1_800_000_200_000))
        expect(remainingSeconds(1_800_000_090)).toBe(0)
    })
})

describe("seconds to confirm", () => {
    beforeEach(() => vi.useFakeTimers({ now: 1_800_000_000_000 }))
    afterEach(() => vi.useRealTimers())

    it("takes the router's count before its clock", () => {
        expect(secondsToConfirm({ confirm_deadline_unix: 86_400, confirm_seconds_left: 70 })).toBe(70)
        expect(secondsToConfirm({ confirm_deadline_unix: 1_800_000_060, confirm_seconds_left: 0 })).toBe(0)
    })

    it("only believes a deadline that makes sense", () => {
        expect(secondsToConfirm({ confirm_deadline_unix: 1_800_000_060 })).toBe(60)
        expect(secondsToConfirm({ confirm_deadline_unix: 86_400 })).toBe(90)
        expect(secondsToConfirm({ confirm_deadline_unix: 1_800_086_400 })).toBe(90)
    })
})

describe("a yes the router refuses", () => {
    beforeEach(() => vi.useFakeTimers())
    afterEach(() => {
        vi.useRealTimers()
        vi.unstubAllGlobals()
    })
    const over = new ApiError("nothing to confirm", undefined, 400)

    it.each([
        ["kept", "confirmed", { last_apply_id: 5, last_apply_phase: "confirmed" }],
        ["undone", "put back", { last_apply_id: 5, last_apply_phase: "rolled_back" }],
        ["unknown", "followed by another one", { last_apply_id: 6, last_apply_phase: "applied", pending_plan_id: 6 }],
    ])("ends as %s when the change was already %s", async (ending, _, state) => {
        const { calls } = answerApi(routerEasy, { "POST /network/confirm": over, "GET /network/state": state })
        await expect(confirmWithFallback(5, 90, "")).resolves.toBe(ending)
        expect(calls.map((c) => c.key)).toEqual(["POST /network/confirm", "GET /network/state"])
    })

    // A health check can have the network for a moment.
    it("is asked again while the change still waits", async () => {
        let busy = true
        answerApi(routerEasy, { "POST /network/confirm": () => (busy ? over : null), "GET /network/state": { pending_plan_id: 5, last_apply_id: 5, last_apply_phase: "applied" } })
        const ending = confirmWithFallback(5, 90, "")
        await vi.advanceTimersByTimeAsync(1000)
        busy = false
        await vi.advanceTimersByTimeAsync(2000)
        await expect(ending).resolves.toBe("kept")
    })
})

describe("dual-address confirm", () => {
    // The box may re-address itself mid-apply, so confirm has to be attempted
    // against both the old and the new address.
    it("produces one url per candidate origin", () => {
        const urls = confirmUrls("http://192.168.1.34:9761", "http://10.77.0.1:9761")
        expect(urls).toHaveLength(2)
        expect(urls[0]).toContain("/api/v1/network/confirm")
        expect(urls[1]).toContain("10.77.0.1")
    })

    it("deduplicates when both origins are the same", () => {
        expect(confirmUrls("http://a:9761", "http://a:9761")).toHaveLength(1)
    })
})
