import i18n from "@/i18n"
import type { OverviewServer } from "@/lib/types/setup"

// The built-in server is called "Local" until somebody names it.
const OWN = ["local", "this server", "this router"]

export function serverName(name: string, role: "router" | "server" = "server"): string {
    if (!OWN.includes(name.trim().toLowerCase())) return name
    return i18n.t(role === "router" ? "machine:thisRouter" : "machine:thisServer")
}

export type ServerCondition = "good" | "busy" | "problem" | "offline" | "maintenance" | "off"

const CONDITIONS: Record<string, ServerCondition> = { working: "good", down: "offline", maintenance: "maintenance", off: "off" }

// The same limits as the backend's own health, which only speaks for the built-in server.
const BUSY = 85
const PROBLEM = 95

/** undefined for a state this page doesn't know, so nothing is claimed about it. */
export function condition(s: Pick<OverviewServer, "state" | "cpu_pct" | "memory_pct" | "disk_pct">): ServerCondition | undefined {
    const known = CONDITIONS[s.state]
    if (known !== "good") return known
    if (Math.max(s.memory_pct, s.disk_pct) >= PROBLEM) return "problem"
    return Math.max(s.cpu_pct, s.memory_pct, s.disk_pct) >= BUSY ? "busy" : "good"
}
export const isRunning = (c: ServerCondition | undefined) => c === "good" || c === "busy" || c === "problem"
