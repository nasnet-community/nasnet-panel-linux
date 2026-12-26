import { render, screen } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, expect, it, vi } from "vitest"
import { ErrorBoundary } from "@/components/ui/error-boundary"
import { useTerminal } from "./use-terminal"

vi.mock("@/lib/page-load", async (original) => ({ ...(await original<typeof import("@/lib/page-load")>()), recoverPage: () => () => {} }))
vi.mock("@xterm/xterm", () => ({ Terminal: class { constructor() { throw new TypeError("Importing a module script failed.") } } }))

afterEach(() => vi.restoreAllMocks())

// Its own "try again" imports the same files, which Chrome has given up on.
it("leaves files that didn't load to the page's boundary", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    function Terminal() {
        const { containerRef } = useTerminal({
            nodeId: 7, isOnline: true, isActive: true, dark: false, onSearch: () => {}, onToolbar: () => {},
            preferences: { fontSize: 14, touchKeys: false, screenReaderMode: false },
        } as Parameters<typeof useTerminal>[0])
        return <div ref={containerRef} />
    }
    render(<QueryClientProvider client={new QueryClient()}><ErrorBoundary><Terminal /></ErrorBoundary></QueryClientProvider>)
    expect(await screen.findByText("Waiting for the panel")).toBeVisible()
})
