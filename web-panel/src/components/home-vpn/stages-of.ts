import type { HomeVPNRun, HomeVPNStep } from "@/lib/types/home-vpn"

/** The stages worth telling. Making the first code, and the test over a VPS, only show when they go wrong. */
export function stagesOf(run: HomeVPNRun): HomeVPNStep[] {
    const quiet = run.way === "vps" ? ["person", "test"] : ["person"]
    return run.steps.filter((s) => !quiet.includes(s.id) || s.state === "failed" || s.state === "warn")
}
