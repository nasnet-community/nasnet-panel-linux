import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import i18n from "@/i18n"
import AuditPage from "../audit"

const { asked, extra } = vi.hoisted(() => ({ asked: vi.fn(), extra: [] as Record<string, unknown>[] }))
const actions = ["network.view_wifi_password", "setup.mode", "setup.applied", "setup.skipped", "setup.open_port", "user.create"]

vi.mock("@/lib/queries", () => ({
  useAuditLogs: (params: unknown) => (asked(params), {
    data: {
      data: [...actions.map((action, i) => ({
        id: i + 1, actor_id: 1, actor_name: "admin", action, entity_type: action.startsWith("setup") ? "setup" : "wifi",
        entity_id: 0, ip_address: "192.0.2.1", source: "web", created_at: "2026-12-23T00:00:00Z",
      })), ...extra],
      meta: { total: actions.length },
    },
    isLoading: false,
  }),
}))

afterEach(async () => {
  cleanup()
  extra.length = 0
  await i18n.changeLanguage("en")
})

it("says in words what was done, and keeps the name the filter wants", () => {
  render(<AuditPage />)
  for (const [action, words] of [
    ["network.view_wifi_password", "Viewed the Wi-Fi password"],
    ["setup.mode", "Changed the panel mode"],
    ["setup.applied", "Finished setup"],
    ["setup.skipped", "Skipped setup"],
    ["setup.open_port", "Opened a port in the firewall"],
    ["user.create", "user.create"], // no words for it yet
  ]) {
    for (const el of screen.getAllByTitle(action)) expect(el).toHaveTextContent(words)
  }
})

it("has the same labels in Persian", async () => {
  await i18n.changeLanguage("fa")
  render(<AuditPage />)
  for (const action of actions.slice(0, -1)) {
    for (const el of screen.getAllByTitle(action)) expect(el.textContent).toMatch(/[\u0600-\u06ff]/)
  }
})

const entry = (over: Record<string, unknown>) => ({
  id: 90, actor_id: 0, actor_name: "", action: "setup.applied", entity_type: "setup", entity_id: 0, source: "system", created_at: "2026-12-23T00:00:00Z", ...over,
})

it("calls whoever did it by name, and the panel when nobody did", () => {
  extra.push(entry({ id: 90 }), entry({ id: 91, actor_name: "scheduler", source: "scheduler", action: "cert_rotate" }), entry({ id: 92, actor_id: 7 }), entry({ id: 93, actor_name: "sara" }))
  render(<AuditPage />)
  expect(screen.getAllByText("The panel")).toHaveLength(4) // two entries, each in the table and in the cards
  expect(screen.getAllByText("User #7")).toHaveLength(2)
  expect(screen.getAllByText("sara")).toHaveLength(2)
  expect(screen.queryByText("User #0")).not.toBeInTheDocument()
})

it("tells a wrong password from a sign-in", () => {
  extra.push(entry({ id: 90, action: "auth.admin_login", new_values: '{"result":"success"}' }), entry({ id: 91, action: "auth.admin_login", new_values: '{"result":"invalid_password"}' }))
  render(<AuditPage />)
  expect(screen.getAllByText("Signed in")).toHaveLength(2)
  expect(screen.getAllByText("Sign-in failed")).toHaveLength(2)
})

it("finds an action by the words on the page and by its own name", () => {
  render(<AuditPage />)
  const field = screen.getByRole("textbox", { name: "Action" })
  fireEvent.change(field, { target: { value: "finished setup" } })
  expect(asked).toHaveBeenLastCalledWith(expect.objectContaining({ action: "setup.applied" }))
  fireEvent.change(field, { target: { value: "user.ban" } })
  expect(asked).toHaveBeenLastCalledWith(expect.objectContaining({ action: "user.ban" }))
})
