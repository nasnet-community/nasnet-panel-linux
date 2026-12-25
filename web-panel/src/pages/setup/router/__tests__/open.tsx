import { vi } from "vitest"
import { configure, render } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createMemoryRouter, RouterProvider } from "react-router"
import type { RadioView } from "@/lib/types/network"
import type { SetupView } from "@/lib/types/setup"
import { answerApi } from "@/test/answers"
import { detectTwoLines, routerNew } from "@/test/fixtures/setup"
import Setup from "../../index"
// Loaded late in the panel; here the first test would wait for it.
import ".."
import { NO_ANSWERS, storeAnswers, type Answers } from "../answers"

// A busy machine needs longer than the usual second to draw the first page.
configure({ asyncUtilTimeout: 4000 })

export const radio: RadioView = {
    phy: "phy0", if_name: "wlp4s0", key: "52:54:00:4e:4e:05", interface_id: 5, role: "unassigned", mode: "",
    supports_ap: true, supports_sta: true, bands: {}, country_code: "", country_code_set: false, ax_supported: true,
    sae_supported: true, sibling_role: "", can_both_bands: true, live: { state: "off", reason: "", network: "" },
}

/** Answers as the browser kept them: both lines chosen, the home Wi-Fi named. */
export const chosen = (over: Partial<Answers> = {}): Answers => ({
    ...NO_ANSWERS,
    setup: "two_lines",
    domestic: { ...NO_ANSWERS.domestic, port: 1, label: "Home fiber" },
    starlink: { ...NO_ANSWERS.starlink, port: 2 },
    wifi: { ...NO_ANSWERS.wifi, ssid: "Rahimi Home" },
    ...over,
})

/** The same after the Wi-Fi's page. Its password doesn't survive a reload. */
export const named = () => chosen({ typed: { ...NO_ANSWERS.typed, psk: true } })

export const PASSWORD = "kettle-orange-47"

/** A network that isn't there: the request never gets an answer. */
export const noAnswer = () => {
    throw new TypeError("Failed to fetch")
}

interface Opening {
    /** The same one again keeps what the browser knows from the last visit. */
    client?: QueryClient
    url?: string
    view?: SetupView
    kept?: Answers
    answers?: Record<string, unknown>
}

export function openWizard({ client, url = "/setup", view = routerNew, kept, answers = {} }: Opening = {}) {
    if (kept) storeAnswers(kept)
    const api = answerApi(view, {
        "GET /network/wifi/radios": [radio],
        "POST /network/setup/detect": detectTwoLines,
        // The new address, which this browser can't reach.
        "GET /k3m9xt": noAnswer,
        ...answers,
    })
    const router = createMemoryRouter([
        { path: "/setup", element: <Setup /> },
        { path: "*", element: <p>Another page</p> },
    ], { initialEntries: [url] })
    const page = render(
        <QueryClientProvider client={client ?? new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
            <RouterProvider router={router} />
        </QueryClientProvider>,
    )
    const step = () => new URLSearchParams(router.state.location.search).get("step")
    return { ...api, router, step, unmount: page.unmount, user: userEvent.setup(vi.isFakeTimers() ? { advanceTimers: vi.advanceTimersByTime.bind(vi) } : {}) }
}
