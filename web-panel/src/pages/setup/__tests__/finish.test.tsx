import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, cleanup, render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createMemoryRouter, RouterProvider } from "react-router"
import type { FirstConnection, SetupRun } from "@/lib/types/setup"
import { answerApi } from "@/test/answers"
import {
    firstConnected, firstNothingArrives, firstWaiting, NOW, routerEasy, routerInProgress, runApplying, runKept, serverEasy, serverRunDone,
} from "@/test/fixtures/setup"
import SetupKeep from "../keep"
import { chosen, openWizard } from "../router/__tests__/open"
import ServerSetup from "../server"

// The drawings themselves have tests of their own. Here only whether they are asked to celebrate.
vi.mock("@/components/machine", async (original) => {
    const Drawing = ({ celebrate }: { celebrate?: boolean }) => <div data-testid="drawing" data-celebrate={!!celebrate} />
    return { ...(await original<object>()), RouterDrawing: Drawing, ServerDrawing: Drawing }
})

const page = (name: string | RegExp) => screen.findByRole("heading", { level: 1, name })
const celebrates = () => screen.getByTestId("drawing").dataset.celebrate === "true"
const later = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date(NOW) })
    sessionStorage.clear()
    localStorage.clear()
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} })
    vi.stubGlobal("scrollTo", vi.fn())
})
afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    window.history.replaceState(null, "", "/")
})

describe("a router setup that got through", () => {
    const here = (run: SetupRun): SetupRun => ({ ...run, address_changes: false, panel_urls: [window.location.origin] })
    const result = () => openWizard({ view: routerEasy, url: "/setup?step=done", answers: { "GET /network/setup/run": here(runKept) } })

    it("is celebrated by whoever saw it happen, and only then", async () => {
        let run = here(runApplying)
        openWizard({ view: routerInProgress, url: "/setup?step=apply", kept: chosen(), answers: { "GET /network/setup/run": () => run } })
        await page("Applying setup")
        expect(celebrates()).toBe(false)
        run = here(runKept)
        await later(3000)
        await page("Setup applied")
        await waitFor(() => expect(celebrates()).toBe(true))

        cleanup()
        result()
        await page("Setup applied")
        await later(1000)
        expect(celebrates()).toBe(false)
    })

    it("is celebrated on the new address, after the link that keeps it", async () => {
        window.history.replaceState(null, "", "/setup/keep#sample-token")
        answerApi(routerInProgress, { "POST /setup/confirm": { kept: true } })
        render(
            <QueryClientProvider client={new QueryClient()}>
                <RouterProvider router={createMemoryRouter([{ path: "*", element: <SetupKeep /> }])} />
            </QueryClientProvider>,
        )
        await page("The setup is kept")
        cleanup()
        result()
        await page("Setup applied")
        await waitFor(() => expect(celebrates()).toBe(true))
    })
})

describe("the first phone on a server", () => {
    function open(step: string, first: () => FirstConnection) {
        localStorage.setItem("nasnet-panel.setup.server", JSON.stringify({ kind: "ip", ip: "203.0.113.24", addressDone: true, name: "Sara", run: serverRunDone.id, runPort: 443 }))
        answerApi(serverEasy, { "GET /setup/server/run": serverRunDone, "GET /setup/server/first": first })
        render(
            <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
                <RouterProvider router={createMemoryRouter([{ path: "/setup", element: <ServerSetup /> }], { initialEntries: [`/setup?step=${step}`] })} />
            </QueryClientProvider>,
        )
    }

    it("is celebrated when it gets in while the code is up", async () => {
        let first = firstWaiting
        open("scan", () => first)
        await page("Scan this to connect Sara")
        expect(celebrates()).toBe(false)
        first = firstConnected
        await later(5000)
        await page("Sara is connected")
        await waitFor(() => expect(celebrates()).toBe(true))
    })

    it("isn't news to somebody who opens the page later", async () => {
        open("scan", () => firstConnected)
        await page("Sara is connected")
        await later(1000)
        expect(celebrates()).toBe(false)
    })

    it("leaves the page before it as it was", async () => {
        let first: FirstConnection = firstNothingArrives
        open("no-connection", () => first)
        await page("Sara hasn’t connected")
        const leads: string[] = []
        const text = Object.getOwnPropertyDescriptor(Node.prototype, "nodeValue")!
        vi.spyOn(Node.prototype, "nodeValue", "set").mockImplementation(function (this: Node, value) {
            leads.push(String(value))
            text.set!.call(this, value)
        })
        first = firstConnected
        await later(5000)
        await page("Sara is connected")
        expect(leads.join()).not.toMatch(/nobody got in/)
    })
})
