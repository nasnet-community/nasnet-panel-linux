import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { publicIPRequest } from "@/test/fixtures/home-vpn"
import * as home from "../home-vpn"

const login = { user: "root", password: "sample-pass-22", key: "", key_passphrase: "" }

beforeEach(() => {
    vi.useFakeTimers()
    // Only the time limit ends it.
    vi.stubGlobal("fetch", vi.fn((_: string, { signal }: { signal: AbortSignal }) => new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))
    })))
})
afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
})

describe("what the router may work on for minutes", () => {
    it.each<[string, () => Promise<unknown>]>([
        ["turning it on", () => home.turnHomeVPN(true)],
        ["the address", () => home.setHomeVPNHost("vpn.example.org")],
        ["the site", () => home.setHomeVPNSite("www.example.org")],
        ["a new person", () => home.addHomeVPNPerson({ name: "Nima" })],
        ["changing a person", () => home.changeHomeVPNPerson(7, { name: "Nima" })],
        ["a new link", () => home.replaceHomeVPNLink(7)],
        ["switching a person", () => home.turnHomeVPNPerson(7, false)],
        ["removing a person", () => home.removeHomeVPNPerson(7)],
        ["setting it up", () => home.setUpHomeVPN(publicIPRequest)],
        ["another try", () => home.retryHomeVPN(login)],
        ["leaving a change", () => home.leaveHomeVPNRun()],
        ["removing it", () => home.removeHomeVPN("clean")],
    ])("waits 200 seconds: %s", async (_, call) => {
        const ended = vi.fn()
        call().catch(ended)
        await vi.advanceTimersByTimeAsync(199_000)
        expect(ended).not.toHaveBeenCalled()
        await vi.advanceTimersByTimeAsync(1_000)
        expect(ended).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: "TIMEOUT" }))
    })
})
