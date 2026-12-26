import { vi } from "vitest"
import { ApiError } from "@/lib/api"
import type { SetupView } from "@/lib/types/setup"
import type { SettingsStatus } from "@/lib/api/settings"
import { dnsAnswers } from "./fixtures/dns"
import { homeVPNAnswers } from "./fixtures/home-vpn"
import { setupAnswers } from "./fixtures/setup"

type Answer = unknown | ApiError | ((body: unknown) => unknown)

export const settingsStatus: SettingsStatus = {
    hub: { started_at: "2026-12-14T18:20:00Z", version: "v1.5.0", port: 9761 },
    restart_pending: [],
    bot: { state: "running", username: "rahimi_home_bot", route: "direct", token_set: true },
    https: { mode: "self-signed" },
    reverse_hub: { listening: false, port: 9762, connected: 0 },
    backup: { result: { at: "2026-12-22T03:00:00Z", ok: true, sent: true, size_bytes: 2_202_009 } },
    maintenance: { active: 0, reach: 0 },
    admin: { username: "admin", chats: 1 },
    metrics: { endpoint: false },
    database: {},
}

// Served without the {success, data} wrapper.
const RAW = new Set(["GET /settings"])

/** Answers the panel's API by "METHOD /path". What isn't listed is an empty list, an ApiError is that failure. */
export function answerApi(view: SetupView | ApiError, answers: Record<string, Answer> = {}) {
    const calls: { key: string; body: unknown }[] = []
    let setup: SetupView | ApiError = view
    const change = (body: unknown) => (setup = { ...(setup as SetupView), ...(body as Partial<SetupView>) })
    const table: Record<string, Answer> = {
        ...setupAnswers,
        ...homeVPNAnswers,
        ...dnsAnswers,
        "GET /auth/me": { id: 1, username: "admin", is_admin: true },
        "GET /settings": {},
        "GET /settings/status": settingsStatus,
        "GET /setup": () => setup,
        "PUT /setup/mode": change,
        "PUT /setup/wizard": change,
        ...answers,
    }
    vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
        const key = `${init?.method ?? "GET"} ${new URL(input, "http://localhost").pathname.replace(/^.*\/api\/v1/, "")}`
        const body: unknown = init?.body ? JSON.parse(String(init.body)) : undefined
        calls.push({ key, body })
        const found = key in table ? table[key] : []
        const data: unknown = await (typeof found === "function" ? (found as (body: unknown) => unknown)(body) : found)
        if (data instanceof Response) return data
        if (data instanceof ApiError) {
            return Response.json({ success: false, error: data.message, ...(data.body as object | undefined) }, { status: data.status })
        }
        return Response.json(RAW.has(key) ? data : { success: true, data })
    }))
    return { calls, sent: (key: string) => calls.filter((c) => c.key === key).map((c) => c.body) }
}
