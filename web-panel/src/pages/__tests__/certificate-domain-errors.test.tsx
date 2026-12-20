import { act, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter } from "react-router"
import { ConfirmDialogProvider } from "@/components/ui/confirm-dialog"
import { getCertificateOverview } from "@/lib/api/certificates"
import { listSNIs } from "@/lib/api/domains"
import type { CertOverview, SNI } from "@/lib/types"
import { CertDomainsSection } from "@/components/certificates/cert-domains-section"
import CertificatesPage from "../certificates"

const { mobile } = vi.hoisted(() => ({ mobile: { value: false } }))

vi.mock("@/lib/api/domains", async (original) => ({
    ...await original<typeof import("@/lib/api/domains")>(),
    listSNIs: vi.fn(),
}))
vi.mock("@/lib/api/certificates", async (original) => ({
    ...await original<typeof import("@/lib/api/certificates")>(),
    getCertificateOverview: vi.fn(),
}))
vi.mock("@/hooks/use-is-mobile", () => ({ useIsMobile: () => mobile.value }))
vi.mock("@/components/domains/add-domain-dialog", () => ({ AddDomainDialog: () => null }))
vi.mock("@/components/domains/domain-details-dialog", () => ({ DomainDetailsDialog: () => null }))
vi.mock("@/components/domains/edit-domain-dialog", () => ({ EditDomainDialog: () => null }))

// Keep the query lifecycle and the page's state handling real; row actions are
// unrelated to load recovery and can be represented by the retrieved names.
vi.mock("@/components/domains/domains-table", () => ({
    DomainsTable: ({ domains, isLoading }: { domains: SNI[]; isLoading: boolean }) => (
        isLoading ? <p>Loading domains...</p> : <div>{domains.map(domain => <p key={domain.id}>{domain.domain}</p>)}</div>
    ),
}))

const domain = { id: 1, name: "Edge", domain: "edge.example.com", is_auto_issued: false } as SNI
const overview: CertOverview = {
    ca: {
        id: 1, type: "ca", common_name: "Proxy CA", serial: "CA-001",
        not_before: "2026-01-01T00:00:00Z", not_after: "2036-01-01T00:00:00Z",
        days_left: 3000, is_revoked: false, fingerprint_sha256: "AA:BB:CC",
    },
    strict_mode: { enabled: false, ready: true, blockers: [] },
    auto_rotate: { enabled: true, days: 30 },
    nodes: [], domains: [], legacy: [], attention: [],
    counts: { active: 1, expiring_30d: 0, revoked: 0, orphans: 0 },
    certificates: [],
}
const emptyOverview: CertOverview = { ...overview, ca: null, counts: { active: 0, expiring_30d: 0, revoked: 0, orphans: 0 } }

function renderPage(page: React.ReactNode) {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={qc}><MemoryRouter><ConfirmDialogProvider>{page}</ConfirmDialogProvider></MemoryRouter></QueryClientProvider>)
    return qc
}

beforeEach(() => {
    vi.clearAllMocks()
    mobile.value = false
    vi.mocked(listSNIs).mockResolvedValue({ success: true, data: [domain] })
    vi.mocked(getCertificateOverview).mockResolvedValue({ success: true, data: overview })
})

describe("domain query recovery", () => {
    it("shows a retryable error instead of an empty list, then recovers", async () => {
        vi.mocked(listSNIs).mockResolvedValueOnce({ success: false, error: "Offline" })
        renderPage(<CertDomainsSection overviewDomains={[]} />)

        expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't load domains")
        expect(screen.queryByText("No domains found")).not.toBeInTheDocument()

        await userEvent.click(screen.getByRole("button", { name: "Try again" }))

        expect(await screen.findByText("edge.example.com")).toBeInTheDocument()
        expect(screen.queryByRole("alert")).not.toBeInTheDocument()
    })

    it("keeps loaded domains visible and warns after a failed refresh", async () => {
        const qc = renderPage(<CertDomainsSection overviewDomains={[]} />)
        await screen.findByText("edge.example.com")
        vi.mocked(listSNIs).mockRejectedValueOnce(new Error("Offline"))

        await act(async () => { await qc.invalidateQueries({ queryKey: ["sni"] }) })

        expect(await screen.findByRole("alert")).toHaveTextContent("Showing the last loaded domains")
        expect(screen.getByText("edge.example.com")).toBeInTheDocument()
        await userEvent.click(screen.getByRole("button", { name: "Try again" }))
        await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument())
    })

    it("still shows an empty state for a successful empty response", async () => {
        vi.mocked(listSNIs).mockResolvedValueOnce({ success: true, data: [] })
        renderPage(<CertDomainsSection overviewDomains={[]} />)

        expect(await screen.findByText("No domains found")).toBeInTheDocument()
        expect(screen.queryByRole("alert")).not.toBeInTheDocument()
    })
})

describe("certificate query recovery", () => {
    it.each(["desktop", "mobile"])("shows an initial error without inventing a missing CA in %s view", async (view) => {
        mobile.value = view === "mobile"
        vi.mocked(getCertificateOverview).mockResolvedValueOnce({ success: false, error: "Offline" })
        renderPage(<CertificatesPage />)

        expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't load certificates")
        expect(screen.queryByText(/Not initialized/)).not.toBeInTheDocument()
        expect(screen.queryByText(/No nodes yet/)).not.toBeInTheDocument()
    })

    it("retries an initial certificate failure and loads the actual CA status", async () => {
        vi.mocked(getCertificateOverview).mockRejectedValueOnce(new Error("Offline"))
        renderPage(<CertificatesPage />)
        await screen.findByRole("alert")

        await userEvent.click(screen.getByRole("button", { name: "Try again" }))

        // A loaded CA: the strict mode button is there and nothing asks to set the CA up.
        expect(await screen.findByRole("button", { name: /Strict mode/ })).toBeInTheDocument()
        expect(screen.queryByRole("button", { name: "Initialize CA" })).not.toBeInTheDocument()
        expect(screen.queryByRole("alert")).not.toBeInTheDocument()
    })

    it("keeps the last certificates and CA status on a failed refresh", async () => {
        const qc = renderPage(<CertificatesPage />)
        await screen.findByRole("button", { name: /Strict mode/ })
        vi.mocked(getCertificateOverview).mockRejectedValueOnce(new Error("Offline"))

        await act(async () => { await qc.invalidateQueries({ queryKey: ["certificates"] }) })

        expect(await screen.findByRole("alert")).toHaveTextContent("These may be out of date")
        expect(screen.getByRole("button", { name: /Strict mode/ })).toBeInTheDocument()
        expect(screen.queryByRole("button", { name: "Initialize CA" })).not.toBeInTheDocument()
        await userEvent.click(screen.getByRole("button", { name: "Try again" }))
        await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument())
    })

    it("shows loading without declaring the CA uninitialized", async () => {
        vi.mocked(getCertificateOverview).mockImplementationOnce(() => new Promise(() => {}))
        renderPage(<CertificatesPage />)

        expect(screen.getByRole("status")).toHaveTextContent("Loading certificates")
        expect(screen.queryByText(/Not initialized/)).not.toBeInTheDocument()
    })

    it("still reports an uninitialized CA after a successful empty response", async () => {
        vi.mocked(getCertificateOverview).mockResolvedValueOnce({ success: true, data: emptyOverview })
        renderPage(<CertificatesPage />)

        expect(await screen.findByRole("button", { name: "Initialize CA" })).toBeInTheDocument()
        expect(screen.getByText(/Not initialized/)).toBeInTheDocument()
        expect(screen.getByText(/No nodes yet/)).toBeInTheDocument()
        expect(screen.queryByRole("alert")).not.toBeInTheDocument()
    })
})
