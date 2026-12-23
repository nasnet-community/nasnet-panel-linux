import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { useEffect, useState } from "react"
import { act, fireEvent, render, screen } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { ApiError } from "@/lib/api"
import { answerApi } from "@/test/answers"
import { routerEasy } from "@/test/fixtures/setup"
import { useFrame } from "../frame-context"
import { RouterFrame } from "../router-frame"

let onEvent: (type: string) => void = () => {}
vi.mock("@/components/providers/events-provider", () => ({ useEventListener: (fn: (type: string) => void) => { onEvent = fn } }))
vi.mock("@/components/network/armed-change-bar", () => ({ ArmedChangeBar: ({ altOrigin }: { altOrigin: string }) => <p>Keep this change? {altOrigin}</p> }))

const state = {
    router_mode: true, takeover_done: true, warnings: [], pending_plan_id: 0, confirm_deadline_unix: 0,
    uplinks: [{ if_name: "enp2s0", slot: "secondary", addrs: ["100.80.2.9/10"] }, { if_name: "enp1s0", slot: "domestic", addrs: ["192.168.1.4/24"] }],
}

/** A dialog that shows its own countdown for the change that waits. */
function OpenDialog() {
    const { hold } = useFrame()
    const [open, setOpen] = useState(true)
    useEffect(() => (open ? hold() : undefined), [hold, open])
    return open ? <button onClick={() => setOpen(false)}>Close the dialog</button> : null
}

function mount(answers: Record<string, unknown>, dialog = false) {
    const api = answerApi(routerEasy, answers)
    render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
            <RouterFrame title="WAN">{({ state: s, armed }) => <><p>{s?.uplinks.length} lines, {armed ? "waiting" : "free"}</p>{dialog && <OpenDialog />}</>}</RouterFrame>
        </QueryClientProvider>,
    )
    return api
}

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }))
afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
})

describe("a router page", () => {
    it("shows its page and names it", async () => {
        mount({ "GET /network/state": state })
        expect(await screen.findByText("2 lines, free")).toBeVisible()
        expect(screen.getByRole("heading", { level: 1, name: "WAN" })).toBeInTheDocument()
        expect(screen.queryByText(/Keep this change/)).not.toBeInTheDocument()
    })

    it("asks to keep a waiting change, and knows the panel's other address", async () => {
        mount({ "GET /network/state": { ...state, pending_plan_id: 8 } })
        expect(await screen.findByText("2 lines, waiting")).toBeVisible()
        expect(screen.getByText(/Keep this change/)).toHaveTextContent("//192.168.1.4:")
    })

    it("hides the bar while a dialog shows the same countdown", async () => {
        mount({ "GET /network/state": { ...state, pending_plan_id: 8 } }, true)
        expect(await screen.findByText("2 lines, waiting")).toBeVisible()
        expect(screen.queryByText(/Keep this change/)).not.toBeInTheDocument()
        fireEvent.click(screen.getByText("Close the dialog"))
        expect(screen.getByText(/Keep this change/)).toBeVisible()
    })

    it.each([[404, "This is not a router"], [500, "The router doesn't answer"]])("says why there is nothing on a %d", async (status, title) => {
        mount({ "GET /network/state": new ApiError("no", undefined, status) })
        expect(await screen.findByText(title)).toBeVisible()
    })

    it("reads the network once for a burst of events", async () => {
        const { sent } = mount({ "GET /network/state": state })
        await screen.findByText("2 lines, free")
        act(() => { for (const type of ["wan.down", "vpn.down", "wan.up", "node.stats"]) onEvent(type) })
        await act(() => vi.advanceTimersByTimeAsync(500))
        expect(sent("GET /network/state")).toHaveLength(2)
    })
})
