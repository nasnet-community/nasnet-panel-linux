import type { ConnectionType, ServerRun, SetupView } from "@/lib/types/setup"
import type { Answers } from "./answers"

/** The `step` in the address. "domain" is the address step while the domain leads elsewhere. */
export const STEPS = ["address", "domain", "person", "review", "apply", "scan", "connected", "no-connection"] as const
export type Step = (typeof STEPS)[number]

const FORM_STEPS: Step[] = ["address", "domain", "person", "review"]

export const isFormStep = (step: Step) => FORM_STEPS.includes(step)

function asStep(text: string | null | undefined): Step | undefined {
    return STEPS.find((s) => s === text)
}

/** The step to show for what the address asks: never ahead of the answers, never away from a running setup. */
export function stepFor(asked: string | null, view: SetupView | undefined, run: ServerRun | undefined, a: Answers): Step {
    if (run?.phase === "applying") return "apply"
    const mine = !!run?.id && a.run === run.id
    if (mine && run?.phase === "done" && !["connected", "no-connection"].includes(asked ?? "")) return "scan"
    if (mine && run?.phase === "failed" && !asked) return "apply"

    const step = asStep(asked) ?? (view?.wizard === "in_progress" ? asStep(view.step) : undefined) ?? "address"
    if (step === "apply" && !a.run) return a.addressDone ? "review" : "address"
    if (step === "domain" && !a.domain) return "address"
    if ((step === "person" || step === "review") && !a.addressDone) return "address"
    return step
}

export const PROTOCOLS: Record<ConnectionType, ("TCP" | "UDP")[]> = {
    vless_reality: ["TCP"],
    wireguard: ["UDP"],
    shadowsocks: ["TCP", "UDP"],
    hysteria2: ["UDP"],
}

/** The first port each type tries. */
export const USUAL_PORT: Record<ConnectionType, number> = {
    vless_reality: 443,
    wireguard: 51820,
    shadowsocks: 8388,
    hysteria2: 443,
}
