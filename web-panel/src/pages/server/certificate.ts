import { useTranslation } from "react-i18next"
import { ApiError } from "@/lib/api"
import { issueSNICertHTTP01, listSNIs } from "@/lib/api/domains"
import { makeServerCertificate } from "@/lib/api/setup"
import { panelSays } from "@/lib/panel-says"
import { certificateFor } from "./connections"
import { olderPanel } from "./ports"

const CHECK_MS = 5000
// The setup may take 5 minutes.
const CHECKS = 60

export class NoCertificate extends Error {
    /** Another certificate or the setup took too long, so this one wasn't tried. */
    busy = false
    /** A reason with words of its own, such as portDeniedCertificate. */
    key = ""
    params: Record<string, string | number> = {}
}

const isBusy = (error: unknown) => error instanceof ApiError && error.status === 409

function reasonOf(error: unknown): NoCertificate {
    const reason = new NoCertificate(error instanceof Error ? error.message : undefined)
    const { key, params } = ((error instanceof ApiError && error.body) || {}) as Partial<NoCertificate>
    reason.busy = isBusy(error)
    reason.key = key ?? ""
    reason.params = params ?? {}
    return reason
}

async function makeTheOldWay(domain: string): Promise<number> {
    const { data, error } = await issueSNICertHTTP01({ name: domain, domain })
    if (!data) throw new Error(error)
    return data.id
}

/** One that is under way, also from before a reload, is waited for. Its answer comes when it's asked for again. */
async function make(domain: string, onBusy: () => void): Promise<number> {
    for (let left = CHECKS; ; left--) {
        try {
            const { data, error } = await makeServerCertificate(domain)
            if (!data?.certificate_id) throw new Error(error)
            return data.certificate_id
        } catch (error) {
            if (olderPanel(error)) return makeTheOldWay(domain)
            if (!isBusy(error) || !left) throw error
        }
        onBusy()
        await new Promise((resolve) => setTimeout(resolve, CHECK_MS))
    }
}

/** The one that is still good, else a new one. */
export async function certificate(domain: string, onBusy: () => void): Promise<number> {
    const { data, error } = await listSNIs()
    if (!data) throw new Error(error)
    const ready = certificateFor(domain, data)
    if (ready) return ready.id
    // Counted before it's known, so a reload in the middle doesn't hide it.
    keepTries(domain, (tries) => [...tries, Date.now()])
    try {
        const id = await make(domain, onBusy)
        keepTries(domain, () => [])
        return id
    } catch (cause) {
        const reason = reasonOf(cause)
        const asked = !reason.busy && !reason.key
        keepTries(domain, (tries) => [...tries.slice(0, -1), ...(asked ? [Date.now()] : [])])
        throw reason
    }
}

/** Why there is none and what to do. The server's own words are always English. */
export function useWhyNot() {
    const { t } = useTranslation("server")
    // The setup meets the same firewall rule, so it has the words for it.
    const { t: setup } = useTranslation("setupServer")
    return (error: NoCertificate, domain: string): string[] => {
        if (error.busy) return [t("dialog.certificateBusy")]
        if (error.key) return [setup(`failed.${error.key}`, { ...error.params, defaultValue: panelSays(error.message) })]
        return [panelSays(error.message), t("dialog.certificateCheck", { domain })]
    }
}

// Five failures in an hour block the domain for an hour. This stops at four, and
// leaves one for the setup, which doesn't count here.
const HOUR = 60 * 60_000
const PAUSE = 20 * 60_000
const AT_ONCE = 2
const STORAGE_KEY = "nasnet-panel.server.certificate-tries"

function readTries(now: number): Record<string, number[]> {
    try {
        const kept: Record<string, number[]> = {}
        for (const [domain, times] of Object.entries(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") as Record<string, unknown>)) {
            const recent = Array.isArray(times) ? times.filter((at): at is number => typeof at === "number" && at <= now && now - at < HOUR) : []
            if (recent.length) kept[domain] = recent
        }
        return kept
    } catch {
        return {}
    }
}

export function keepTries(domain: string, change: (tries: number[]) => number[]) {
    const kept = readTries(Date.now())
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...kept, [domain]: change(kept[domain] ?? []) }))
    } catch {
        // A private window may refuse; then nothing is counted.
    }
}

/** When the next try is all right, 0 for now. */
export function nextTry(domain: string, now = Date.now()): number {
    const tries = readTries(now)[domain] ?? []
    const next = tries.length < AT_ONCE ? 0 : tries[tries.length - 1] + PAUSE
    return next > now ? next : 0
}
