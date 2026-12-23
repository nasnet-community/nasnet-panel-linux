import type { ReactNode } from "react"
import { QueryClient, QueryClientProvider, focusManager } from "@tanstack/react-query"
import { act, renderHook } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { useServerOverview, useSubscriptionCounts } from "@/lib/queries"
import { useBlockedDomains } from "@/lib/queries/use-analytics"
import { answerApi } from "@/test/answers"
import { serverAdvanced } from "@/test/fixtures/setup"
import { useEventsFeed } from "../use-events-feed"

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => {
    focusManager.setFocused(undefined)
    vi.useRealTimers()
    vi.unstubAllGlobals()
})

it("asks for nothing while the tab is hidden", async () => {
    const { calls } = answerApi(serverAdvanced)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
    const pass = (minutes: number) => act(() => vi.advanceTimersByTimeAsync(minutes * 60_000))
    renderHook(() => { useServerOverview(); useSubscriptionCounts(); useEventsFeed("server", 10); useBlockedDomains(1, 4) }, { wrapper })
    await pass(6)
    const kinds = () => new Set(calls.map((c) => c.key)).size
    expect(kinds()).toBe(4)
    expect(calls.length).toBeGreaterThan(20)

    act(() => focusManager.setFocused(false))
    const before = calls.length
    await pass(30)
    expect(calls).toHaveLength(before)
})
