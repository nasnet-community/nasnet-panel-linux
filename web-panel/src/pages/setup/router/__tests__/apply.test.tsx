import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, render, screen, waitFor, within } from "@testing-library/react"
import { ApiError } from "@/lib/api"
import { toast } from "@/lib/toast"
import type { NetworkState, VPNProfile, WireGuardConfig } from "@/lib/types/network"
import type { SetupRequest, SetupRun } from "@/lib/types/setup"
import {
    HOME_URL, NOW, currentSetup, detectTwoLines, overviewTwoVPNs, overviewVPNDown, overviewWorking, planGood, routerEasy, routerInProgress, runApplying, runFailed, runIdle, runKept,
    runKeptNoVPN, runRolledBack, runWaiting,
} from "@/test/fixtures/setup"
import { NO_SECRETS, fromRequest } from "../answers"
import { buildModel } from "../model"
import { StepReconnect } from "../step-reconnect"
import { PASSWORD, chosen, noAnswer, openWizard, radio } from "./open"

const page = (name: string) => screen.findByRole("heading", { level: 1, name })
const button = (name: string | RegExp) => screen.getByRole("button", { name })
const later = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
/** The drawing in words. */
const picture = () => screen.getByRole("img", { name: /^Drawing of/ }).getAttribute("aria-label")
const KEEP = `${HOME_URL}/setup/keep#sample-token`

/** The router's answer to "how far is it", which the test moves along. */
function router(first: SetupRun | (() => never)) {
    let now: SetupRun | (() => never) = first
    return { say: (next: SetupRun | (() => never)) => (now = next), run: () => (typeof now === "function" ? now() : now) }
}
const here = (run: SetupRun): SetupRun => ({ ...run, address_changes: false, panel_urls: [window.location.origin] })

/** Goes through the last page with a password typed, so it's still in memory. */
async function applyFrom(r: ReturnType<typeof router>, answers: Record<string, unknown> = {}) {
    const w = openWizard({ url: "/setup?step=wifi", kept: chosen(), answers: { "GET /network/setup/run": r.run, ...answers } })
    await page("Name the home Wi-Fi")
    await w.user.clear(screen.getByLabelText("Password"))
    await w.user.type(screen.getByLabelText("Password"), PASSWORD)
    await w.user.click(button("Next"))
    await page("Check it, then apply")
    await waitFor(() => expect(button("Apply setup")).toBeEnabled())
    await w.user.click(button("Apply setup"))
    return w
}

beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date(NOW) })
    sessionStorage.clear()
    localStorage.clear()
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} })
    vi.stubGlobal("scrollTo", vi.fn())
    for (const kind of ["success", "error", "info"] as const) vi.spyOn(toast, kind)
})
afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
})

describe("while it applies", () => {
    it("shows every step, stays calm when the connection drops, and keeps the setup by itself", async () => {
        const r = router(runIdle)
        const w = await applyFrom(r, {
            "POST /network/setup/apply": () => {
                r.say(here(runApplying))
                return here(runApplying)
            },
            "POST /network/setup/confirm": () => {
                r.say(here(runKept))
                return null
            },
        })
        expect(await page("Applying setup")).toHaveFocus()
        expect(w.step()).toBe("apply")
        const rows = screen.getAllByRole("listitem").map((li) => li.textContent)
        expect(rows).toEqual(expect.arrayContaining([expect.stringMatching(/Home fiber.*Working/), expect.stringMatching(/NasNet VPN.*Connecting/), expect.stringMatching(/Home ports.*Next/)]))
        expect(screen.queryByRole("button", { name: "Skip setup" })).not.toBeInTheDocument()

        r.say(noAnswer)
        await later(12_000)
        expect(screen.getAllByText(/The connection dropped for a moment/).length).toBeGreaterThan(0)
        await page("Applying setup")

        r.say(here(runWaiting))
        await later(3000)
        await page("Setup applied")
        expect(w.sent("POST /network/setup/confirm")).toEqual([{ plan_id: runWaiting.plan_id }])
        expect(w.step()).toBe("done")
        expect(sessionStorage.getItem("nasnet-panel.setup.router")).toBeNull()
    })

    it("goes on with the drawing of the review", async () => {
        const r = router(runIdle)
        await applyFrom(r, {
            "POST /network/setup/apply": () => {
                r.say(runWaiting)
                return runApplying
            },
        })
        const drawing = document.querySelector("[data-stage] > *")
        await page("Now join the new home network")
        expect(document.querySelector("[data-stage=reconnect] > *")).toBe(drawing)
        r.say(runKept)
        await later(3000)
        await page("Setup applied")
        expect(document.querySelector("[data-stage=done] > *")).toBe(drawing)
    })

    it("keeps asking to keep the setup when the first try gets lost", async () => {
        let tries = 0
        const r = router(here(runWaiting))
        const w = openWizard({
            view: routerInProgress, url: "/setup?step=apply", kept: chosen(),
            answers: {
                "GET /network/setup/run": r.run,
                "POST /network/setup/confirm": () => {
                    if (tries++ === 0) return noAnswer()
                    r.say(here(runKept))
                    return null
                },
            },
        })
        await later(5000)
        await page("Setup applied")
        expect(w.sent("POST /network/setup/confirm")).toHaveLength(2)
    })

    it("opens where it is, whatever the address asks for", async () => {
        const w = openWizard({ url: "/setup?step=choose", kept: chosen(), answers: { "GET /network/setup/run": here(runApplying) } })
        await page("Applying setup")
        await waitFor(() => expect(w.step()).toBe("apply"))
        await w.router.navigate("/setup?step=wan")
        await page("Applying setup")
        expect(w.sent("POST /network/setup/detect")).toEqual([])
    })
})

describe("when the router doesn't say what is going on", () => {
    it("waits for it instead of starting over", async () => {
        const r = router(noAnswer)
        const w = openWizard({ url: "/setup?step=wan", kept: chosen(), answers: { "GET /network/setup/run": r.run } })
        await page("The router doesn’t answer")
        expect(w.sent("POST /network/setup/detect")).toEqual([])
        r.say(here(runApplying))
        await later(3000)
        await page("Applying setup")
    })
})

describe("on a new address", () => {
    it("shows where to go, with the token, the password and the time left", async () => {
        const r = router(runIdle)
        const w = await applyFrom(r, {
            "POST /network/setup/apply": () => {
                r.say(runWaiting)
                return { ...runApplying, confirm_token: "sample-token" }
            },
        })
        await page("Now join the new home network")
        expect(screen.getByRole("timer")).toHaveTextContent(/Goes back in 2:\d\d/)
        expect(screen.getByLabelText("New panel address")).toHaveValue(KEEP)
        expect(screen.getByRole("link", { name: "Open the new address" })).toHaveAttribute("href", KEEP)
        expect(screen.getByLabelText("Wi-Fi password")).toHaveValue(PASSWORD)
        expect(screen.getByRole("heading", { name: "Join Rahimi Home" })).toBeInTheDocument()

        // Seeing the run from the old address proves nothing about the new one.
        await later(6000)
        expect(w.sent("POST /network/setup/confirm")).toEqual([])
        expect(JSON.stringify(sessionStorage)).not.toContain("sample-token")
    })

    it("shows it as well when the router goes silent before it says so", async () => {
        const r = router(runIdle)
        await applyFrom(r, {
            "POST /network/setup/apply": () => {
                r.say(noAnswer)
                return { ...runApplying, confirm_token: "sample-token" }
            },
        })
        await page("Applying setup")
        await later(12_000)
        await page("Now join the new home network")
        expect(screen.getByLabelText("New panel address")).toHaveValue(KEEP)
        await later(180_000)
        expect(screen.getByRole("timer")).toHaveTextContent("Going back now")

        r.say(runRolledBack)
        await later(6000)
        await page("Everything is back as it was")
    })

    /** Shows the new address, with an end that is years off on the router's clock. */
    const waitWith = async (answer: (askedFor: number) => Partial<SetupRun>) => {
        const from = performance.now()
        const r = router(runIdle)
        await applyFrom(r, {
            "GET /network/setup/run": () => {
                const run = r.run()
                return run.phase === "waiting" ? { ...run, ...answer((performance.now() - from) / 1000) } : run
            },
            "POST /network/setup/apply": () => {
                r.say({ ...runWaiting, deadline_unix: 86_400 })
                return { ...runApplying, confirm_token: "sample-token" }
            },
        })
        await page("Now join the new home network")
        return r
    }
    const timer = () => {
        const [, m, s] = /(\d+):(\d\d)/.exec(screen.getByRole("timer").textContent ?? "") ?? []
        return Number(m) * 60 + Number(s)
    }

    it("counts the router's seconds, whatever its clock or the computer's says", async () => {
        const r = await waitWith((after) => ({ seconds_left: Math.ceil(150 - after) }))
        const before = timer()
        expect(before).toBeGreaterThan(100)
        expect(before).toBeLessThanOrEqual(150)
        // The bar shows the very number the words say.
        expect(document.querySelector<HTMLElement>(".mo-drain")!.style.transform).toBe(`scaleX(${before / 180})`)
        vi.setSystemTime(Date.now() + 3_600_000)
        await later(10_000)
        expect(before - timer()).toBeGreaterThanOrEqual(10)
        expect(before - timer()).toBeLessThan(15)

        // On its own once the router is out of reach.
        r.say(noAnswer)
        const alone = timer()
        await later(3000)
        vi.setSystemTime(Date.now() - 7_200_000)
        await later(7000)
        expect(alone - timer()).toBeGreaterThanOrEqual(10)
        expect(alone - timer()).toBeLessThan(15)
    })

    it("counts the whole window with an older router whose clock is wrong", async () => {
        await waitWith(() => ({ seconds_left: undefined }))
        const before = timer()
        expect(before).toBeGreaterThan(170)
        await later(10_000)
        expect(before - timer()).toBeGreaterThanOrEqual(10)
        expect(before - timer()).toBeLessThan(15)
    })

    it("doesn't take a clock that jumped for a router that is gone", async () => {
        const r = router(runIdle)
        await applyFrom(r, {
            "POST /network/setup/apply": () => {
                r.say(runApplying)
                return { ...runApplying, confirm_token: "sample-token" }
            },
        })
        await page("Applying setup")
        await later(2000)
        r.say(noAnswer)
        await later(2000)
        vi.setSystemTime(Date.now() + 3_600_000)
        await later(2000)
        expect(screen.getByRole("heading", { level: 1, name: "Applying setup" })).toBeInTheDocument()
        await later(8000)
        await page("Now join the new home network")
        expect(timer()).toBeGreaterThan(150)
    })

    it("goes there by itself as soon as it answers", async () => {
        const a = chosen()
        const model = buildModel(a, NO_SECRETS, { detect: detectTwoLines, settled: detectTwoLines, ports: detectTwoLines.ports, radios: [radio] }, { domestic: "Home internet", starlink: "Starlink" })
        let up = false
        vi.stubGlobal("fetch", vi.fn(async () => (up ? new Response() : noAnswer())))
        const go = vi.fn()
        render(
            <StepReconnect
                run={runWaiting} model={model} answers={a} secrets={NO_SECRETS} handover={{ urls: [HOME_URL], token: "sample-token" }}
                lost={false} applying={false} apply={vi.fn()} left={160} open={go}
            />,
        )
        await later(4000)
        expect(go).not.toHaveBeenCalled()
        up = true
        await later(4000)
        expect(go.mock.calls).toEqual([[KEEP]])
    })
})

describe("when it went back", () => {
    it("says why, and asks for the lost password before it tries again", async () => {
        const onWifi = { ...detectTwoLines, ports: detectTwoLines.ports.map((p) => ({ ...p, you: false })) }
        const w = openWizard({
            view: routerInProgress, url: "/setup?step=apply", kept: chosen({ typed: { psk: true, vpn: false, domestic: false, starlink: false } }),
            answers: { "GET /network/setup/run": runRolledBack, "GET /network/setup/detect": onWifi, "POST /network/setup/detect": onWifi },
        })
        await page("Everything is back as it was")
        expect(screen.getByText(/This computer didn’t join Rahimi Home in time/)).toBeInTheDocument()
        await w.user.click(button("Try again"))
        await page("Check it, then apply")
        expect(screen.getByText(/Passwords aren’t kept when the page reloads/)).toBeInTheDocument()
        expect(w.sent("POST /network/setup/apply")).toEqual([])
    })

    it("tries the same answers again while the password is still here", async () => {
        const r = router(runIdle)
        const w = await applyFrom(r, {
            "POST /network/setup/apply": () => {
                r.say(here(runFailed))
                return here(runApplying)
            },
        })
        await later(3000)
        await page("Everything is back as it was")
        expect(screen.getByText("enp2s0 got no address in 30 seconds")).toBeInTheDocument()
        expect(screen.getByText("Starlink didn’t work")).toBeInTheDocument()
        await w.user.click(button("Try again"))
        const [first, second] = w.sent("POST /network/setup/apply") as SetupRequest[]
        expect(second).toEqual({ ...first, request_id: second.request_id })
        expect(second.request_id).not.toBe(first.request_id)
    })

    it("doesn't blame the Wi-Fi when this computer is on a cable", async () => {
        const open = (run: SetupRun) => openWizard({ view: routerInProgress, url: "/setup?step=apply", kept: chosen(), answers: { "GET /network/setup/run": run } })
        const w = open(runRolledBack)
        await page("Everything is back as it was")
        expect(await screen.findByText(/This computer is on a cable, so it may have kept its old address/)).toBeInTheDocument()
        expect(screen.queryByText(/join Rahimi Home/)).not.toBeInTheDocument()
        expect(picture()).toMatch(/NasNet VPN, disconnected again.*Wired devices, not set up.*Rahimi Home, off again/)
        w.unmount()
        open({ ...runRolledBack, address_changes: false })
        await page("Everything is back as it was")
        await waitFor(() => expect(screen.queryByText("Likely cause")).not.toBeInTheDocument())
    })

    /** A second setup with another Wi-Fi name and VPN, over the one in use. */
    const second = { ...fromRequest(currentSetup, true), wifi: { ...fromRequest(currentSetup, true).wifi, ssid: "Garden" }, vpn: { source: "own" as const, name: "Frankfurt", server: "", known: true } }

    it("draws the setup from before once it runs again", async () => {
        let overview = { ...overviewVPNDown, paths: overviewVPNDown.paths.map((p) => (p.id === "foreign" ? { ...p, state: "waiting" as const } : p)) }
        openWizard({ view: routerEasy, url: "/setup?step=apply", kept: second, answers: { "GET /network/setup/run": runRolledBack, "GET /network/overview": () => overview } })
        await page("Everything is back as it was")
        await waitFor(() => expect(picture()).toContain("NasNet VPN, connecting"))
        expect(picture()).toContain("Wired devices, ready on enp3s0 and enp4s0")
        expect(picture()).toMatch(/Rahimi Home, 6 devices, over Wi-Fi: working/)
        expect(picture()).not.toMatch(/Garden|Frankfurt|again|not set up/)
        overview = overviewWorking
        await later(6000)
        expect(picture()).toMatch(/NasNet VPN, connected, over Starlink: working/)
    })

    it("asks for the settings again after the undo, not for the ones it was opened with", async () => {
        const r = router(here(runApplying))
        let now = { ...currentSetup, wifi: { ...currentSetup.wifi!, ssid: "Garden" } }
        openWizard({ view: routerEasy, url: "/setup?step=apply", kept: second, answers: { "GET /network/setup/run": r.run, "GET /network/setup/current": () => now } })
        await page("Applying setup")
        now = { ...now, wifi: { ...now.wifi, ssid: "Rahimi Home" } }
        r.say(runRolledBack)
        await later(3000)
        await page("Everything is back as it was")
        await waitFor(() => expect(picture()).toContain("Rahimi Home, 6 devices"))
        expect(picture()).not.toContain("Garden")
    })

    // What the router says when nothing had begun, and when the undo got stuck halfway.
    const neverBegan: SetupRun = { ...runFailed, plan_id: 0, undo_reason: "", error: { step: "", message: "Nothing was changed. The router is busy with another change. Try again." } }
    const halfBack: SetupRun = { ...runFailed, undo_reason: "", error: { step: "starlink", message: "The setup didn't work, and the old settings aren't all back yet. The router keeps trying." } }
    const openBack = (run: SetupRun | (() => SetupRun), answers: Record<string, unknown> = {}) =>
        openWizard({ view: routerInProgress, url: "/setup?step=apply", kept: chosen({ wifi: { ...chosen().wifi, off: true } }), answers: { "GET /network/setup/run": run, ...answers } })

    it("says so when nothing had begun", async () => {
        openBack(neverBegan)
        await page("The setup didn’t start")
        expect(screen.getByText(/Nothing was changed on this router/)).toBeInTheDocument()
        expect(screen.queryByText("What was undone")).not.toBeInTheDocument()
    })

    it("doesn't say everything is back while it isn't, and keeps looking", async () => {
        const r = router(halfBack)
        openBack(r.run)
        await page("Not everything is back yet")
        expect(screen.getByText(/The router keeps trying/)).toBeInTheDocument()
        expect(screen.queryByText(/Nothing was changed/)).not.toBeInTheDocument()
        expect(screen.queryByText("What was undone")).not.toBeInTheDocument()
        expect(screen.queryByText(/off again|disconnected again/)).not.toBeInTheDocument()
        r.say({ ...runRolledBack, undo_reason: "step_failed" })
        await later(5000)
        await page("Everything is back as it was")
    })

    it("undoes the rest when asked, and says why when it can't", async () => {
        const r = router(halfBack)
        let tries = 0
        const w = openBack(r.run, {
            "POST /network/setup/undo": () => {
                if (tries++ === 0) return new ApiError("The cable of enp2s0 is out", undefined, 500)
                r.say({ ...runRolledBack, undo_reason: "by_hand" })
                return r.run()
            },
        })
        await page("Not everything is back yet")
        await w.user.click(button("Undo again"))
        expect(await screen.findByText("The cable of enp2s0 is out")).toBeInTheDocument()
        expect(toast.error).toHaveBeenCalledWith("It couldn’t be undone", { description: "The cable of enp2s0 is out" })
        await w.user.click(button("Undo again"))
        await page("Everything is back as it was")
        expect(toast.success).toHaveBeenCalledWith("The old settings are back")
    })

    it("says why it can't try again", async () => {
        const w = openBack(runRolledBack, { "POST /network/setup/apply": new ApiError("Another change is still waiting to be kept.", undefined, 409) })
        await page("Everything is back as it was")
        await w.user.click(button("Try again"))
        expect(await screen.findByText("Another change is still waiting to be kept.")).toBeInTheDocument()
        expect(toast.error).toHaveBeenCalledWith("The setup wasn’t applied", { description: "Another change is still waiting to be kept." })
    })

    it("goes to the box to tick when the router asks first", async () => {
        const verdicts = [{ rule: "setup_home", level: "confirm", message: "This router gets no home network, so the panel only opens over an internet line. Type CONFIRM to continue.", field: "home.interface_ids" }]
        const w = openBack(runRolledBack, {
            "POST /network/setup/apply": new ApiError("validation failed", undefined, 400, { verdicts }),
            "POST /network/setup/plan": { ...planGood, verdicts },
        })
        await page("Everything is back as it was")
        await w.user.click(button("Try again"))
        await page("Check it, then apply")
        await w.user.click(await screen.findByRole("checkbox", { name: "Yes, go on anyway" }))
        await w.user.click(button("Apply setup"))
        await waitFor(() => expect(w.sent("POST /network/setup/apply").at(-1)).toMatchObject({ confirmed: true }))
    })

    it("can be left for later", async () => {
        const w = openWizard({ view: routerInProgress, url: "/setup?step=apply", kept: chosen(), answers: { "GET /network/setup/run": runRolledBack } })
        await page("Everything is back as it was")
        await w.user.click(button("Finish later"))
        await screen.findByText("Another page")
        expect(w.sent("PUT /setup/wizard").at(-1)).toMatchObject({ wizard: "skipped" })
    })
})

describe("when it's done", () => {
    const done = (over: Partial<Parameters<typeof openWizard>[0]> & object = {}, run: SetupRun = runKept) =>
        openWizard({ view: routerEasy, url: "/setup?step=done", ...over, answers: { "GET /network/setup/run": run, ...over.answers } })

    it("lists what works and the address to remember", async () => {
        const w = done()
        await page("Setup applied")
        expect(screen.getByText("Direct over Home fiber")).toBeInTheDocument()
        expect(screen.getByText("NasNet VPN over Starlink")).toBeInTheDocument()
        expect(screen.getByLabelText("Panel address to remember")).toHaveValue(HOME_URL)
        expect(screen.queryByRole("button", { name: "Set your own password" })).not.toBeInTheDocument()
        await w.user.click(button("Open the dashboard"))
        await screen.findByText("Another page")
        expect(w.router.state.location.pathname).toBe("/dashboard")
    })

    it("doesn't say that all is well while the home Wi-Fi isn't there", async () => {
        const wifi = (wifi_live: typeof overviewWorking.home.wifi_live) => ({ ...overviewWorking, home: { ...overviewWorking.home, wifi_live } })
        const r = router(runKept)
        const first = done({ answers: { "GET /network/setup/run": r.run, "GET /network/overview": wifi({ state: "failed", reason: "not_started", network: "" }) } })
        await page("Setup applied, but the home Wi-Fi isn’t working")
        expect(screen.getByText("Rahimi Home isn’t working")).toBeInTheDocument()
        expect(picture()).toMatch(/Rahimi Home, not working, over Wi-Fi: not working/)
        first.unmount()
        done({ answers: { "GET /network/overview": wifi({ state: "starting", reason: "", network: "" }) } })
        await page("Setup applied")
        expect(await screen.findByText("Rahimi Home is starting")).toBeInTheDocument()
    })

    it("stays calm while the VPN is on its first tries, and warns once one failed", async () => {
        const vpn = (state: SetupRun["vpn"]["state"]): SetupRun => ({
            ...runKept, steps: runKept.steps.map((s) => (s.id === "vpn" ? { ...s, state: state === "failed" ? "failed" : "working", latency_ms: null } : s)),
            vpn: { source: "nasnet", state, next_try_unix: null, error: "" },
        })
        const waiting = { ...overviewVPNDown, paths: overviewVPNDown.paths.map((p) => (p.id === "foreign" ? { ...p, state: "waiting" as const } : p)) }
        const r = router(vpn("getting"))
        done({ answers: { "GET /network/setup/run": r.run, "GET /network/overview": waiting } })
        for (const state of ["getting", "connecting"] as const) {
            r.say(vpn(state))
            await later(4000)
            await page("Setup applied")
            expect(screen.getByText(/NasNet VPN is connecting, which takes a moment/)).toBeInTheDocument()
            expect(screen.getByText("They open once the VPN is connected")).toBeInTheDocument()
            expect(screen.queryByText(/isn’t up|Blocked|Trying now/)).not.toBeInTheDocument()
            expect(picture()).toMatch(/NasNet VPN, connecting, over Starlink: connecting/)
        }
        r.say(vpn("failed"))
        await later(4000)
        await page("Setup applied, but the VPN isn’t up")
        expect(screen.getByText("NasNet VPN doesn’t answer. Everything else works.")).toBeInTheDocument()
        expect(picture()).toContain("NasNet VPN, doesn’t answer")
        // The next try is no reason to take the warning back.
        r.say(vpn("getting"))
        await later(4000)
        await page("Setup applied, but the VPN isn’t up")
        expect(screen.getByText("Trying now")).toBeInTheDocument()
        r.say(runKept)
        await later(4000)
        await page("Setup applied")
        expect(screen.getByText("Everything works. Checked just now.")).toBeInTheDocument()
    })

    it("warns about a VPN that is still trying long after the setup", async () => {
        done({ answers: { "GET /network/overview": overviewVPNDown } }, { ...runKept, started_at: "2026-12-22T21:20:00Z", vpn: { source: "nasnet", state: "getting", next_try_unix: null, error: "" } })
        await page("Setup applied, but the VPN isn’t up")
        expect(screen.getByText("Trying now")).toBeInTheDocument()
    })

    it("names the VPN that is in use now, not a spare or an old one", async () => {
        const first = done({ answers: { "GET /network/overview": overviewTwoVPNs } })
        expect(await screen.findByText("NasNet VPN over Starlink")).toBeInTheDocument()
        await later(1000)
        expect(screen.getByText("NasNet VPN over Starlink")).toBeInTheDocument()
        first.unmount()
        done({ answers: { "GET /network/overview": { ...overviewTwoVPNs, paths: overviewTwoVPNs.paths.map((p) => (p.id === "foreign" ? { ...p, vpn: "Frankfurt" } : p)) } } })
        expect(await screen.findByText("Frankfurt over Starlink")).toBeInTheDocument()
    })

    it("offers a password of one's own only while it's the installer's", async () => {
        const w = done({ view: { ...routerEasy, default_password: true } })
        await page("Setup applied")
        await w.user.click(button("Set your own password"))
        expect(await screen.findByRole("dialog")).toBeInTheDocument()
    })

    it("counts down to the next try of a missing VPN", async () => {
        const w = done({ answers: { "GET /network/overview": overviewVPNDown } }, runKeptNoVPN)
        await page("Setup applied, but the VPN isn’t up")
        expect(screen.getByText(/Next try in 1:\d\d/)).toBeInTheDocument()
        await w.user.click(button("Try now"))
        await waitFor(() => expect(w.sent("POST /network/vpn/retry")).toHaveLength(1))
        expect(toast.success).toHaveBeenCalledWith("Trying the VPN again")
    })

    const config: WireGuardConfig = { private_key: "x", address: "10.66.0.2/32", suggested_name: "Frankfurt", peer: { public_key: "y", allowed_ips: ["0.0.0.0/0"], endpoint: "198.51.100.24:51820" } }
    const vpn = (over: Partial<VPNProfile>): VPNProfile => ({
        id: 1, name: "NasNet VPN", type: "wireguard", source: "nasnet", enabled: true, priority: 0, weight: 1, wg_slot: 0, config, public_key: "y",
        created_at: NOW, updated_at: NOW, ...over,
    })
    const frankfurt = vpn({ id: 2, name: "Frankfurt", source: "own", enabled: false, wg_slot: null })
    const TEXT = "[Interface]\nPrivateKey = sample"
    const pasteOwn = async (w: ReturnType<typeof done>) => {
        await page("Setup applied, but the VPN isn’t up")
        await w.user.click(button("Use my own WireGuard"))
        const dialog = await screen.findByRole("dialog")
        await w.user.click(within(dialog).getByRole("textbox", { name: /Paste a config/ }))
        await w.user.paste(TEXT)
        await w.user.click(await within(dialog).findByRole("button", { name: "Use Frankfurt" }))
        return dialog
    }

    it("adds a VPN of one's own without sending the setup again", async () => {
        let overview = overviewVPNDown
        let state: Partial<NetworkState> = {}
        const w = done({
            answers: {
                "GET /network/overview": () => overview,
                "GET /network/state": () => state,
                "GET /network/vpn/profiles": [vpn({}), frankfurt],
                "POST /network/vpn/parse": config,
                "POST /network/vpn/profiles": frankfurt,
                "POST /network/vpn/profiles/2/use": () => {
                    state = { pending_plan_id: 12, last_apply_id: 12, last_apply_phase: "applied", confirm_seconds_left: 80 }
                    return { plan_id: 12, confirm_deadline_unix: 0, confirm_seconds_left: 80 }
                },
                "POST /network/confirm": () => {
                    state = { last_apply_id: 12, last_apply_phase: "confirmed" }
                    overview = { ...overviewWorking, paths: overviewWorking.paths.map((p) => (p.id === "foreign" ? { ...p, vpn: "Frankfurt" } : p)) }
                    return null
                },
            },
        }, runKeptNoVPN)
        await pasteOwn(w)
        const ask = await screen.findByRole("dialog", { name: "Use Frankfurt?" })
        expect(w.sent("POST /network/vpn/profiles")).toEqual([{ name: "Frankfurt", raw: TEXT }])
        await w.user.click(within(ask).getByRole("button", { name: "Use it" }))
        await w.user.click(await within(ask).findByRole("button", { name: "Keep it" }))
        await page("Setup applied")
        expect(toast.success).toHaveBeenCalledWith("Foreign sites go through Frankfurt")
        expect(screen.getByText("Frankfurt over Starlink")).toBeInTheDocument()
        expect(w.sent("POST /network/setup/apply")).toEqual([])
    })

    it("tells inside the dialog when the other VPN is refused, and adds it only once", async () => {
        let tries = 0
        const w = done({
            answers: {
                "GET /network/overview": overviewVPNDown,
                "POST /network/vpn/parse": config,
                "POST /network/vpn/profiles": () => (tries++ === 0 ? new ApiError("This VPN was refused", undefined, 400) : frankfurt),
                "PUT /network/vpn/profiles/2": frankfurt,
                "GET /network/vpn/profiles": () => (tries === 1 ? [] : new ApiError("The list is busy", undefined, 500)),
            },
        }, runKeptNoVPN)
        const dialog = await pasteOwn(w)
        expect(await within(dialog).findByText("This VPN was refused")).toBeInTheDocument()
        // Stored, but what else is on couldn't be read.
        await w.user.click(within(dialog).getByRole("button", { name: "Use Frankfurt" }))
        expect(await within(dialog).findByText("The list is busy")).toBeInTheDocument()
        await w.user.click(within(dialog).getByRole("button", { name: "Use Frankfurt" }))
        await waitFor(() => expect(w.sent("PUT /network/vpn/profiles/2")).toHaveLength(1))
        expect(w.sent("POST /network/vpn/profiles")).toHaveLength(2)
        expect(w.sent("POST /network/setup/apply")).toEqual([])
    })
})
