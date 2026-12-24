import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createMemoryRouter, RouterProvider } from "react-router"
import { ApiError } from "@/lib/api"
import { useAuthStore } from "@/store/auth-store"
import { answerApi } from "@/test/answers"
import { routerInProgress } from "@/test/fixtures/setup"
import SetupKeep from "../keep"

function open(hash: string, answer: unknown = { kept: true }) {
    window.history.replaceState(null, "", `/setup/keep${hash}`)
    const api = answerApi(routerInProgress, { "POST /setup/confirm": answer })
    const router = createMemoryRouter([{ path: "/setup/keep", element: <SetupKeep /> }], { initialEntries: ["/setup/keep"] })
    render(
        <QueryClientProvider client={new QueryClient()}>
            <RouterProvider router={router} />
        </QueryClientProvider>,
    )
    return api
}
const heading = (name: string) => screen.findByRole("heading", { level: 1, name })

beforeEach(() => {
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} })
    useAuthStore.setState({ isAuthenticated: false })
})
afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    window.history.replaceState(null, "", "/")
})

describe("/setup/keep", () => {
    it("keeps the setup and takes the token off the address bar", async () => {
        const api = open("#sample-token")
        expect(window.location.hash).toBe("")
        expect(window.location.pathname).toBe("/setup/keep")
        expect(await heading("The setup is kept")).toHaveFocus()
        expect(api.sent("POST /setup/confirm")).toEqual([{ token: "sample-token" }])
        expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/login?callbackUrl=%2Fsetup%3Fstep%3Ddone")
    })

    it("leads straight to the result when somebody is signed in", async () => {
        useAuthStore.setState({ isAuthenticated: true })
        open("#sample-token")
        await heading("The setup is kept")
        expect(screen.getByRole("link", { name: "See the result" })).toHaveAttribute("href", "/setup?step=done")
    })

    it("says when nothing waits any more, or the token is wrong", async () => {
        open("#old", new ApiError("gone", undefined, 410))
        await heading("Nothing is waiting here")
        expect(screen.getByRole("link", { name: "Sign in" })).toBeInTheDocument()
    })

    it("sends somebody outside to the home network, then keeps it by itself", async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true })
        let home = false
        open("#sample-token", () => {
            if (!home) throw new ApiError("open the panel from the home network to keep this change", undefined, 409)
            return { kept: true }
        })
        await heading("Join the home network first")
        home = true
        await act(() => vi.advanceTimersByTimeAsync(2500))
        await heading("The setup is kept")
    })

    it("asks nothing without a token", async () => {
        const api = open("")
        expect(await screen.findByRole("link", { name: "Sign in" })).toBeInTheDocument()
        expect(api.sent("POST /setup/confirm")).toEqual([])
    })

    it("waits for a setup that is still being applied, then keeps it by itself", async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true })
        const early = () => new ApiError("still working", undefined, 409)
        let answer: () => unknown = early
        const api = open("#sample-token", () => answer())
        await heading("Still applying the setup")
        expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument()
        expect(screen.queryByRole("link", { name: "Sign in" })).not.toBeInTheDocument()
        await act(() => vi.advanceTimersByTimeAsync(20_000))
        await heading("Still applying the setup")
        expect(api.sent("POST /setup/confirm").length).toBeGreaterThan(5)

        // The home network drops out for a moment.
        answer = () => { throw new TypeError("Failed to fetch") }
        await act(() => vi.advanceTimersByTimeAsync(6000))
        await heading("Still applying the setup")

        answer = () => ({ kept: true })
        await act(() => vi.advanceTimersByTimeAsync(3000))
        expect(await heading("The setup is kept")).toHaveFocus()
        const asked = api.sent("POST /setup/confirm").length
        await act(() => vi.advanceTimersByTimeAsync(10_000))
        expect(api.sent("POST /setup/confirm")).toHaveLength(asked)
    })

    it("says so when the router stays away, or when it's too late after all", async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true })
        let answer: () => unknown = () => new ApiError("still working", undefined, 409)
        open("#sample-token", () => answer())
        await heading("Still applying the setup")
        answer = () => { throw new TypeError("Failed to fetch") }
        await act(() => vi.advanceTimersByTimeAsync(26_000))
        await heading("The router didn’t answer")
        answer = () => new ApiError("gone", undefined, 410)
        await act(() => vi.advanceTimersByTimeAsync(6000))
        await heading("Nothing is waiting here")
    })

    it("tries again by itself while the router doesn't answer", async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true })
        let up = false
        const api = open("#sample-token", () => {
            if (!up) throw new TypeError("Failed to fetch")
            return { kept: true }
        })
        const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) })
        await user.click(await screen.findByRole("button", { name: "Try again" }))
        await waitFor(() => expect(api.sent("POST /setup/confirm")).toHaveLength(2))
        up = true
        await act(() => vi.advanceTimersByTimeAsync(6000))
        await heading("The setup is kept")
        expect(api.sent("POST /setup/confirm")).toHaveLength(3)
    })
})
