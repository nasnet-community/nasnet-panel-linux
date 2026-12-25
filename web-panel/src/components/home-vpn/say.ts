import i18n from "@/i18n"
import { ApiError } from "@/lib/api"
import { verdictsFromError } from "@/lib/api/network"
import { ltr, rtl } from "@/lib/net-format"
import { panelSays } from "@/lib/panel-says"
import { toast } from "@/lib/toast"
import type { HomeVPNError } from "@/lib/types/home-vpn"

const words = (key: string, params: Record<string, unknown> = {}) => i18n.t(`homeVpn:${key}`, params)

type Problem = Pick<HomeVPNError, "code" | "params" | "message">

/** What the panel refused, when it named a reason. */
export function problemOf(error: unknown): Problem {
    // The checks say what is wrong. The error itself only says that something is.
    const message = verdictsFromError(error)[0]?.message ?? (error instanceof Error ? error.message : "")
    const body = (error instanceof ApiError ? error.body : undefined) as { code?: string; params?: HomeVPNError["params"] } | undefined
    return { code: body?.code ?? "", params: body?.params ?? null, message }
}

// These name a port. Without one they say it another way.
const LACKS: Record<string, { number: string; says: string }> = { port_taken: { number: "free", says: "noneFree" }, tunnel_down: { number: "port", says: "noPort" } }

/** What went wrong and what to do next. A code this page doesn't know says it in the panel's words. */
export function problemWords({ code, params, message }: Problem): { title: string; next: string } {
    if (!code || !i18n.exists(`homeVpn:problem.${code}.title`)) return { title: words("problem.unknown"), next: panelSays(message) }
    const values = Object.fromEntries(Object.entries(params ?? {}).map(([name, value]) => {
        if (typeof value !== "string") return [name, value]
        const said = panelSays(value)
        return [name, said === value ? ltr(value) : said]
    }))
    const lack = LACKS[code]
    const next = lack && !Number(values[lack.number]) ? lack.says : "next"
    return { title: rtl(words(`problem.${code}.title`, values)), next: rtl(words(`problem.${code}.${next}`, values)) }
}

/** The one line for a toast or a field. */
export function reasonOf(error: unknown): string {
    // The browser gave up, so the panel has no words for it.
    if (error instanceof ApiError && error.code === "TIMEOUT") return words("tooLate")
    const problem = problemOf(error)
    const { title, next } = problemWords(problem)
    return title === words("problem.unknown") ? next : title
}

export const sayFailed = (error: unknown) => void toast.error(words("toast.failed"), { description: reasonOf(error) })

/** Every action says how it went. False when it failed. */
export async function tell(work: Promise<unknown>, done: string): Promise<boolean> {
    try {
        await work
    } catch (error) {
        sayFailed(error)
        return false
    }
    toast.success(done)
    return true
}
