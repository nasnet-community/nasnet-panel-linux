import { useEffect } from "react"
import { ApiError } from "@/lib/api"
import { getNetworkState } from "@/lib/api/network"
import { getApiBaseUrl } from "@/lib/config"
import { useAuthStore } from "@/store/auth-store"

// A page's code didn't load: an update took the old files away, or the connection broke.
// Chrome remembers a failed import until the page is loaded again, so trying the import again can't help.

const failed = new WeakSet<object>()
window.addEventListener("vite:preloadError", (e) => failed.add(e.payload))

// Vite leaves an import without files of its own alone; each browser words that error its own way.
const SAYS = /dynamically imported module|importing a module script failed|unable to preload css/i

export function isLoadError(error: unknown): boolean {
    return error instanceof Error && (failed.has(error) || SAYS.test(error.message))
}

// ---- What a reload would lose

const typedIn = new Set<Element>()
window.addEventListener("input", (e) => { if (e.target instanceof Element) typedIn.add(e.target) }, true)

const holds = new Set<object>()

/** For edits that aren't typed: while on, the page doesn't reload by itself. */
export function useHoldReload(on: boolean) {
    useEffect(() => {
        if (!on) return
        const hold = {}
        holds.add(hold)
        return () => { holds.delete(hold) }
    }, [on])
}

export function hasUnsavedInput(): boolean {
    for (const el of typedIn) if (!el.isConnected) typedIn.delete(el)
    return holds.size > 0 || typedIn.size > 0
}

/** The wizard is where its change gets kept, so there a reload helps instead of getting in the way. */
const inWizard = () => window.location.pathname.startsWith(`${getApiBaseUrl()}/setup`)

async function changeWaits(): Promise<boolean> {
    if (inWizard() || !useAuthStore.getState().isAuthenticated) return false
    try {
        return !!(await getNetworkState()).data?.pending_plan_id
    } catch (e) {
        if (e instanceof ApiError && e.status) return false // not a router
        throw e
    }
}

// ---- The reload

/** Longer than any browser waits for a file, so a page that keeps failing can't go round in circles. */
const ONCE_IN_MS = 10 * 60_000
const mark = () => `nasnet-panel.reloaded:${window.location.pathname}`

function reloadedAlready(): boolean {
    try {
        return Date.now() - Number(sessionStorage.getItem(mark()) ?? 0) < ONCE_IN_MS
    } catch {
        return true // nothing to count with, so ask
    }
}

/** Up to v1.4.1 the panel let browsers keep "no such file" for a year. */
async function forgetMissing() {
    const missing = (performance.getEntriesByType("resource") as PerformanceResourceTiming[]).filter((r) => r.responseStatus === 404 && r.name.includes("/assets/"))
    await Promise.all(missing.map((r) => fetch(r.name, { cache: "reload", signal: AbortSignal.timeout(3000) }).catch(() => undefined)))
}

export async function reloadPage() {
    await forgetMissing()
    window.location.reload()
}

/** Asks for this very page, so a reload can't end on the browser's own error page. */
async function panelAnswers(): Promise<boolean> {
    try {
        const { pathname, search } = window.location
        const res = await fetch(pathname + search, { cache: "no-store", headers: { Accept: "text/html" }, signal: AbortSignal.timeout(5000) })
        return res.ok && !!res.headers.get("Content-Type")?.includes("text/html")
    } catch {
        return false
    }
}

const LOOK_EVERY_MS = 2000
const AWAY_AFTER_MS = 15_000

/** wait: the panel is out of reach. away: for long. again, unsaved, change: it could reload, but asks first. */
export type LoadState = "wait" | "away" | "again" | "unsaved" | "change"

/** Waits for the panel and reloads the page once, or says why it doesn't. Returns the way to stop. */
export function recoverPage(say: (state: LoadState) => void, saving: () => boolean): () => void {
    let stopped = false
    let timer: ReturnType<typeof setTimeout>
    const since = Date.now()

    const next = async (): Promise<LoadState | "reload"> => {
        if (!(await panelAnswers()) || saving()) return "wait"
        if (reloadedAlready()) return "again"
        if (hasUnsavedInput()) return "unsaved"
        return (await changeWaits()) ? "change" : "reload"
    }
    const look = async () => {
        const state = await next().catch(() => "wait" as const)
        if (stopped) return
        if (state === "reload") {
            sessionStorage.setItem(mark(), String(Date.now()))
            return reloadPage()
        }
        say(state === "wait" && Date.now() - since >= AWAY_AFTER_MS ? "away" : state)
        // From here on it is the person's turn: a form that closes may still be saving.
        if (state === "again" || state === "unsaved") return
        timer = setTimeout(look, LOOK_EVERY_MS)
    }
    void look()
    return () => {
        stopped = true
        clearTimeout(timer)
    }
}
