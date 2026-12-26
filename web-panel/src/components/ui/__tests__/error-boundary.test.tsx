import { lazy, Suspense } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import i18n from "@/i18n"
import { recoverPage, reloadPage } from "@/lib/page-load"
import { ErrorBoundary } from "../error-boundary"

vi.mock("@/lib/page-load", async (original) => ({ ...(await original<typeof import("@/lib/page-load")>()), recoverPage: vi.fn(() => () => {}), reloadPage: vi.fn() }))

const show = (error: Error) => {
    const Page = lazy(() => Promise.reject(error))
    render(<QueryClientProvider client={new QueryClient()}><ErrorBoundary><Suspense><Page /></Suspense></ErrorBoundary></QueryClientProvider>)
}
beforeEach(() => { vi.spyOn(console, "error").mockImplementation(() => {}) })
afterEach(async () => { vi.restoreAllMocks(); await i18n.changeLanguage("en") })

it("waits in plain words instead of showing the browser's error", async () => {
    show(new TypeError("Failed to fetch dynamically imported module: https://192.0.2.1/x/assets/nodes-a.js"))
    expect(await screen.findByText("Waiting for the panel")).toBeVisible()
    expect(screen.queryByText(/dynamically imported|assets/)).not.toBeInTheDocument()
    expect(screen.queryByRole("button")).not.toBeInTheDocument()
})

it.each([["en", "This page didn't load", "Reload"], ["fa", "این صفحه باز نشد", "بارگذاری دوباره"]])("offers a reload when it can't go on by itself (%s)", async (language, title, button) => {
    await i18n.changeLanguage(language)
    vi.mocked(recoverPage).mockImplementationOnce((say) => { say("again"); return () => {} })
    show(new TypeError("Importing a module script failed."))
    expect(await screen.findByText(title)).toBeVisible()
    await userEvent.click(screen.getByRole("button", { name: button }))
    expect(reloadPage).toHaveBeenCalledTimes(1)
})

it("keeps its card for a page's own errors", async () => {
    show(new Error("x is undefined"))
    expect(await screen.findByRole("button", { name: "Try Again" })).toBeVisible()
})
