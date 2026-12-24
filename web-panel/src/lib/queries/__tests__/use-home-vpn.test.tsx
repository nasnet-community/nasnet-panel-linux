import type { ReactNode } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, renderHook, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { ApiError } from "@/lib/api"
import { needsConfirm, verdictsFromError } from "@/lib/api/network"
import { queryKeys } from "@/lib/queries/keys"
import type { HomeVPNRun } from "@/lib/types/home-vpn"
import type { SetupView } from "@/lib/types/setup"
import { answerApi } from "@/test/answers"
import {
    checkIdle, checkModemOpens, checkNoAnswer, checkRunning, homeRunDone, homeRunFailed, homeRunHeld, homeRunIdle, homeRunNeedsLogin,
    homeRunWorking, personLink, publicIPCheckRequest, sitesFound, sitesIdle, sitesSearching, viewFailed, viewLeftOnVPS, viewNeedsLogin, viewNotSetUp,
    viewOn, viewSettingUp, viewSwitchedOff, vpnServerVerdicts, vpsCheckRequest,
} from "@/test/fixtures/home-vpn"
import { routerEasy, serverEasy } from "@/test/fixtures/setup"
import {
    homeVPNCheckInterval, homeVPNRunInterval, homeVPNSitesInterval, useHasHomeVPN, useHomeVPN, useHomeVPNCheck, useHomeVPNLink, useHomeVPNRun,
    useRemoveHomeVPN, useRemoveHomeVPNPerson, useRetryHomeVPN, useSetHomeVPNHost, useSetPanelAccess, useStartHomeVPNCheck, useTurnHomeVPN,
} from "../use-home-vpn"

let client: QueryClient
const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
const render = <T,>(hook: () => T) => renderHook(hook, { wrapper }).result

beforeEach(() => {
    localStorage.clear()
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
})
afterEach(() => {
    client.clear()
    vi.useRealTimers()
    vi.unstubAllGlobals()
})

describe("asking again", () => {
    it("goes on every second while something works, and stops when it waits for somebody", () => {
        for (const run of [undefined, homeRunHeld, homeRunWorking]) expect(homeVPNRunInterval(run)).toBe(1000)
        for (const run of [homeRunIdle, homeRunDone, homeRunNeedsLogin, homeRunFailed.internal]) expect(homeVPNRunInterval(run)).toBe(false)
        expect([undefined, checkRunning, checkIdle, checkNoAnswer].map(homeVPNCheckInterval)).toEqual([1000, 1000, false, false])
        expect([undefined, sitesSearching, sitesIdle, sitesFound].map(homeVPNSitesInterval)).toEqual([1000, 1000, false, false])
    })

    it("reads the view every 10 seconds where it is shown, and once for the tabs", async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true })
        const { sent } = answerApi(routerEasy, { "GET /home-vpn": viewOn })
        const tabs = renderHook(() => useHomeVPN(), { wrapper })
        await waitFor(() => expect(tabs.result.current.data).toEqual(viewOn))
        await act(() => vi.advanceTimersByTimeAsync(25_000))
        expect(sent("GET /home-vpn")).toHaveLength(1)
        renderHook(() => useHomeVPN({ poll: true }), { wrapper })
        await act(() => vi.advanceTimersByTimeAsync(21_000))
        // once when it opened, and twice since
        expect(sent("GET /home-vpn")).toHaveLength(4)
    })
})

describe("the tab", () => {
    const has = async (view: SetupView, home: unknown) => {
        const api = answerApi(view, { "GET /home-vpn": home })
        const result = render(() => useHasHomeVPN())
        await waitFor(() => expect(client.isFetching()).toBe(0))
        return { shown: result.current, asked: api.sent("GET /home-vpn").length }
    }

    it.each([["setting_up", viewSettingUp], ["failed", viewFailed], ["needs_login", viewNeedsLogin], ["on", viewOn], ["switched_off", viewSwitchedOff]])(
        "is there while %s", async (_, view) => expect((await has(routerEasy, view)).shown).toBe(true),
    )

    it("isn't there before that, nor when nothing answers", async () => {
        expect((await has(routerEasy, viewNotSetUp)).shown).toBe(false)
        client.clear()
        expect((await has(routerEasy, new ApiError("not found", undefined, 404))).shown).toBe(false)
    })

    it("stays while a VPS still has to be cleaned", async () => {
        expect((await has(routerEasy, viewLeftOnVPS)).shown).toBe(true)
    })

    it("isn't asked for on a VPN server", async () => {
        expect(await has(serverEasy, viewOn)).toEqual({ shown: false, asked: 0 })
    })
})

describe("the check", () => {
    it("forgets the last answer when a new one starts, and keeps no password", async () => {
        let answer: unknown = checkNoAnswer
        const { sent } = answerApi(routerEasy, { "GET /home-vpn/check": () => answer, "POST /home-vpn/check": () => { answer = checkModemOpens; return { id: "c2" } } })
        const result = render(() => ({ check: useHomeVPNCheck(), start: useStartHomeVPNCheck() }))
        await waitFor(() => expect(result.current.check.data).toEqual(checkNoAnswer))
        await act(() => result.current.start.mutateAsync(publicIPCheckRequest))
        await waitFor(() => expect(result.current.check.data).toEqual(checkModemOpens))
        expect(sent("POST /home-vpn/check")).toEqual([publicIPCheckRequest])

        const vps = renderHook(() => useStartHomeVPNCheck(), { wrapper })
        await act(() => vps.result.current.mutateAsync(vpsCheckRequest))
        vps.unmount()
        await waitFor(() => expect(JSON.stringify(client.getMutationCache().getAll().map((m) => m.state.variables))).not.toContain(vpsCheckRequest.password))
    })
})

describe("the job", () => {
    it("tells the tab when it gets somewhere", async () => {
        let run: HomeVPNRun = homeRunWorking
        const { sent } = answerApi(routerEasy, { "GET /home-vpn/run": () => run, "GET /home-vpn": viewOn })
        const result = render(() => ({ run: useHomeVPNRun(), view: useHomeVPN() }))
        await waitFor(() => expect(result.current.run.data).toEqual(homeRunWorking))
        await act(() => result.current.run.refetch())
        expect(sent("GET /home-vpn")).toHaveLength(1)
        run = homeRunDone
        await act(() => result.current.run.refetch())
        await waitFor(() => expect(sent("GET /home-vpn")).toHaveLength(2))
    })

    it("is tried again with a login only when there is one", async () => {
        const { sent } = answerApi(routerEasy)
        const login = { user: "root", password: "sample-pass-22", key: "", key_passphrase: "" }
        const result = render(() => useRetryHomeVPN())
        await act(() => result.current.mutateAsync(undefined))
        await act(() => result.current.mutateAsync(login))
        expect(sent("POST /home-vpn/retry")).toEqual([{}, { login }])
        expect(client.getQueryData(queryKeys.homeVPNRun())).toEqual(homeRunWorking)
    })
})

describe("changes", () => {
    it("show at once", async () => {
        const { sent } = answerApi(routerEasy)
        const result = render(() => useTurnHomeVPN())
        await act(() => result.current.mutateAsync(false))
        expect(sent("PUT /home-vpn/on")).toEqual([{ on: false }])
        expect(client.getQueryData(queryKeys.homeVPNView())).toEqual(viewSwitchedOff)
    })

    it("keep the warning beside a saved domain", async () => {
        const verdicts = [vpnServerVerdicts.elsewhere]
        answerApi(routerEasy, { "PUT /home-vpn/host": () => Response.json({ success: true, data: viewOn, verdicts }) })
        const result = render(() => useSetHomeVPNHost())
        expect(await act(() => result.current.mutateAsync("vpn.example.org"))).toMatchObject({ view: viewOn, verdicts })
    })

    it("say what happens to the VPS when it is removed", async () => {
        const { sent } = answerApi(routerEasy, { "DELETE /home-vpn": { vps: "unreachable", command: "" } })
        const result = render(() => useRemoveHomeVPN())
        expect(await act(() => result.current.mutateAsync("clean"))).toEqual({ vps: "unreachable", command: "" })
        expect(sent("DELETE /home-vpn")).toEqual([{ vps: "clean" }])
    })

    it("take an answer with nothing in it for a success", async () => {
        const { sent } = answerApi(routerEasy)
        const result = render(() => useRemoveHomeVPNPerson())
        await act(() => result.current.mutateAsync(7))
        expect(sent("DELETE /home-vpn/people/7")).toHaveLength(1)
    })

    it("read a link once, and the people after it", async () => {
        const { sent } = answerApi(routerEasy, { "GET /home-vpn": viewOn })
        const view = render(() => useHomeVPN())
        await waitFor(() => expect(view.current.data).toEqual(viewOn))
        const result = render(() => ({ link: useHomeVPNLink(7), none: useHomeVPNLink(null) }))
        await waitFor(() => expect(result.current.link.data).toEqual(personLink))
        await waitFor(() => expect(sent("GET /home-vpn")).toHaveLength(2))
        expect(sent("GET /home-vpn/people/7/link")).toHaveLength(1)
        expect(result.current.none.fetchStatus).toBe("idle")
    })

    it("ask before the panel closes for this browser", async () => {
        const refusal = new ApiError("confirm", undefined, 409, { verdicts: [vpnServerVerdicts.homeOnly] })
        const { sent } = answerApi(routerEasy, { "PUT /network/panel-access": (body: unknown) => ((body as { confirmed: boolean }).confirmed ? { home_only: true } : refusal) })
        const result = render(() => useSetPanelAccess())
        const error = await act(() => result.current.mutateAsync({ homeOnly: true }).catch((e: unknown) => e))
        expect(needsConfirm(error)).toBe(true)
        expect(verdictsFromError(error)).toEqual([vpnServerVerdicts.homeOnly])
        await act(() => result.current.mutateAsync({ homeOnly: true, confirmed: true }))
        expect(sent("PUT /network/panel-access")).toEqual([{ home_only: true, confirmed: false }, { home_only: true, confirmed: true }])
    })
})
