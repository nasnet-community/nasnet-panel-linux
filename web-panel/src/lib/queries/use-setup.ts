import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query"
import {
    applyServerSetup,
    applySetup,
    checkDomain,
    confirmSetup,
    confirmSetupByToken,
    getCurrentSetup,
    getDetect,
    getFirstConnection,
    getNetworkHistory,
    getNetworkOverview,
    getServerAddress,
    getServerOverview,
    getServerRun,
    getSetup,
    getSetupRun,
    joinSetupWifi,
    leaveSetupWifi,
    planServerSetup,
    planSetup,
    retryVPN,
    scanSetupWifi,
    setPanelMode,
    setWizard,
    startDetect,
    undoSetup,
} from "@/lib/api/setup"
import { ApiError, type ApiResponse } from "@/lib/api"
import { queryKeys } from "@/lib/queries/keys"
import type {
    PanelMode,
    PanelRole,
    ServerRun,
    ServerSetupRequest,
    SetupRequest,
    SetupRun,
    SetupView,
    SetupWifiJoin,
    SetWizardRequest,
} from "@/lib/types/setup"

function unwrap<T>(res: ApiResponse<T>, fallback: string): T {
    if (!res.success) throw new Error(res.error || fallback)
    return res.data as T
}

// ── Role and mode ────────────────────────────────────────────────────────

interface RoleAndMode {
    role: PanelRole
    mode: PanelMode
}

const REMEMBERED_KEY = "nasnet-panel.mode"

// A backend without /setup has every page and no wizard.
const OLDER_BACKEND: RoleAndMode = { role: "router", mode: "advanced" }

function remember(view: SetupView) {
    try {
        localStorage.setItem(REMEMBERED_KEY, JSON.stringify({ role: view.role, mode: view.mode }))
    } catch {
        // Private windows may refuse; the tabs then wait for the server.
    }
}

function forget() {
    try {
        localStorage.removeItem(REMEMBERED_KEY)
    } catch {
        // Nothing was kept then.
    }
}

function readRemembered(): RoleAndMode | null {
    try {
        const v = JSON.parse(localStorage.getItem(REMEMBERED_KEY) ?? "null") as Partial<RoleAndMode> | null
        if (v && (v.role === "router" || v.role === "server") && (v.mode === "easy" || v.mode === "advanced")) {
            return { role: v.role, mode: v.mode }
        }
    } catch {
        // Not ours, or broken. Same as nothing.
    }
    return null
}

function storeView(qc: QueryClient, view: SetupView) {
    remember(view)
    qc.setQueryData(queryKeys.setupView(), view)
}

// An older backend answers an unknown address with 404 or with the panel's own page.
function isMissingEndpoint(error: unknown): boolean {
    if (!(error instanceof ApiError)) return false
    return error.status === 404 || (error.status === 200 && error.code === "INVALID_RESPONSE")
}

export function useSetup(enabled = true) {
    return useQuery({
        queryKey: queryKeys.setupView(),
        queryFn: async () => {
            try {
                const view = unwrap(await getSetup(), "Failed to read the panel state")
                remember(view)
                return view
            } catch (error) {
                if (isMissingEndpoint(error)) forget()
                throw error
            }
        },
        enabled,
        staleTime: 30 * 1000,
        retry: false,
    })
}

/**
 * The panel's role and mode. Until the server answers it gives the last known
 * ones, so the tabs don't jump; `known` is false when there is nothing to go by.
 */
export function useMode(): RoleAndMode & { known: boolean } {
    // Not `error`: a refetch clears it, and the page would drop back to waiting.
    const { data, isFetched } = useSetup()
    if (data) return { role: data.role, mode: data.mode, known: true }
    const remembered = readRemembered()
    if (remembered) return { ...remembered, known: true }
    return { ...OLDER_BACKEND, known: isFetched }
}

export function useSetMode() {
    const qc = useQueryClient()
    return useMutation({
        mutationFn: async (mode: PanelMode) => unwrap(await setPanelMode(mode), "Failed to change the mode"),
        onSuccess: (view) => storeView(qc, view),
    })
}

export function useSetWizard() {
    const qc = useQueryClient()
    return useMutation({
        mutationFn: async (req: SetWizardRequest) => unwrap(await setWizard(req), "Failed to save the setup step"),
        onSuccess: (view) => storeView(qc, view),
    })
}

/** For the public page behind the new address. Errors carry the status: 410 or 403. */
export function useConfirmSetupByToken() {
    return useMutation({
        mutationFn: async (token: string) => unwrap(await confirmSetupByToken(token), "Failed to keep the setup"),
    })
}

// ── Finding the lines ────────────────────────────────────────────────────

interface PollOptions {
    poll?: boolean
    enabled?: boolean
}

/** Reads the last check. With `poll` it follows the cables live, once a second. */
export function useDetect({ poll = false, enabled = true }: PollOptions = {}) {
    return useQuery({
        queryKey: queryKeys.networkSetupDetect(),
        queryFn: async () => unwrap(await getDetect(), "Failed to read the ports"),
        enabled,
        refetchInterval: poll ? 1000 : false,
        retry: false,
    })
}

/** Starts a check. `true` checks again even when the last one is fresh. */
export function useStartDetect() {
    const qc = useQueryClient()
    return useMutation({
        mutationFn: async (force: boolean) => unwrap(await startDetect(force), "Failed to check the ports"),
        onSuccess: (view) => qc.setQueryData(queryKeys.networkSetupDetect(), view),
    })
}

export function useSetupWifiScan() {
    return useMutation({
        mutationFn: async (interfaceId: number) =>
            unwrap(await scanSetupWifi(interfaceId), "Failed to look for networks").networks,
    })
}

export function useSetupWifiJoin() {
    const qc = useQueryClient()
    return useMutation({
        mutationFn: async (req: SetupWifiJoin) => unwrap(await joinSetupWifi(req), "Failed to join the network"),
        onSuccess: () => void qc.invalidateQueries({ queryKey: queryKeys.networkSetupDetect() }),
    })
}

export function useSetupWifiLeave() {
    const qc = useQueryClient()
    return useMutation({
        mutationFn: async () => unwrap(await leaveSetupWifi(), "Failed to leave the network"),
        onSuccess: () => void qc.invalidateQueries({ queryKey: queryKeys.networkSetupDetect() }),
    })
}

// ── Router setup ─────────────────────────────────────────────────────────

/** The undo got stuck: some old settings are missing, and the router keeps trying. */
export const notAllBack = (run: SetupRun | null | undefined) =>
    // Without a plan nothing had begun, so there is nothing to put back.
    run?.phase === "failed" && !run.undo_reason && !!run.plan_id

/** Every second while something moves, slower while only the VPN or the end of an undo is missing. */
export function setupRunInterval(run: SetupRun | undefined): number | false {
    switch (run?.phase) {
        case "kept":
            return run.vpn.state === "connected" ? false : 3000
        case "rolled_back":
            return false
        case "failed":
            return notAllBack(run) ? 3000 : false
        default:
            return 1000
    }
}

/** With `poll` it follows the run until it ends, through lost connections too. */
export function useSetupRun({ poll = false, enabled = true }: PollOptions = {}) {
    return useQuery({
        queryKey: queryKeys.networkSetupRun(),
        queryFn: async () => unwrap(await getSetupRun(), "Failed to read the setup"),
        enabled,
        refetchInterval: (query) => (poll ? setupRunInterval(query.state.data) : false),
        retry: false,
    })
}

export function useCurrentSetup(enabled = true) {
    return useQuery({
        queryKey: queryKeys.networkSetupCurrent(),
        queryFn: async () => unwrap(await getCurrentSetup(), "Failed to read the current setup"),
        enabled,
        // Any page can change it, so a remembered one is no use.
        staleTime: 0,
        retry: false,
    })
}

/** Only the last call counts, so it can run on every (debounced) keystroke. */
export function useSetupPlan() {
    return useMutation({
        mutationFn: async (req: SetupRequest) => unwrap(await planSetup(req), "Failed to check the setup"),
    })
}

/** A refused setup throws; verdictsFromError() from lib/api/network says why. */
export function useApplySetup() {
    const qc = useQueryClient()
    return useMutation({
        mutationFn: async (req: SetupRequest) => unwrap(await applySetup(req), "Failed to apply the setup"),
        onSuccess: (run) => qc.setQueryData(queryKeys.networkSetupRun(), run),
    })
}

function refreshAfterSetup(qc: QueryClient) {
    void qc.invalidateQueries({ queryKey: queryKeys.network })
    void qc.invalidateQueries({ queryKey: queryKeys.setup })
    // Its own job starts once the home network is kept.
    void qc.invalidateQueries({ queryKey: queryKeys.homeVPN })
}

export function useConfirmSetup() {
    const qc = useQueryClient()
    return useMutation({
        mutationFn: async (planId: number) => unwrap(await confirmSetup(planId), "Failed to keep the setup"),
        onSuccess: () => refreshAfterSetup(qc),
    })
}

export function useUndoSetup() {
    const qc = useQueryClient()
    return useMutation({
        mutationFn: async () => unwrap(await undoSetup(), "Failed to undo the setup"),
        onSuccess: () => refreshAfterSetup(qc),
    })
}

// ── Overview and history ─────────────────────────────────────────────────

export function useNetworkOverview(enabled = true) {
    return useQuery({
        queryKey: queryKeys.networkOverview(),
        queryFn: async () => unwrap(await getNetworkOverview(), "Failed to read the overview"),
        enabled,
        staleTime: 2 * 1000,
        refetchInterval: 5 * 1000,
        retry: false,
    })
}

export function useNetworkHistory(hours = 24, enabled = true) {
    return useQuery({
        queryKey: queryKeys.networkHistory(hours),
        queryFn: async () => unwrap(await getNetworkHistory(hours), "Failed to read the history"),
        enabled,
        staleTime: 30 * 1000,
        refetchInterval: 60 * 1000,
        retry: false,
    })
}

export function useRetryVPN() {
    const qc = useQueryClient()
    return useMutation({
        mutationFn: async () => unwrap(await retryVPN(), "Failed to try the VPN again"),
        onSuccess: () => {
            void qc.invalidateQueries({ queryKey: queryKeys.networkOverview() })
            void qc.invalidateQueries({ queryKey: queryKeys.networkSetupRun() })
            void qc.invalidateQueries({ queryKey: queryKeys.networkVPNStatus() })
        },
    })
}

export function useServerOverview(enabled = true) {
    return useQuery({
        queryKey: queryKeys.serverOverview(),
        queryFn: async () => unwrap(await getServerOverview(), "Failed to read the overview"),
        enabled,
        staleTime: 5 * 1000,
        refetchInterval: 10 * 1000,
        retry: false,
    })
}

// ── VPN server setup ─────────────────────────────────────────────────────

export function useServerAddress(enabled = true) {
    return useQuery({
        queryKey: queryKeys.serverAddress(),
        queryFn: async () => unwrap(await getServerAddress(), "Failed to find this server's address"),
        enabled,
        staleTime: 60 * 1000,
        retry: false,
    })
}

/** Only the last call counts, so it can run on every (debounced) keystroke. */
export function useDomainCheck() {
    return useMutation({
        mutationFn: async (domain: string) => unwrap(await checkDomain(domain), "Failed to check the domain"),
    })
}

export function useServerPlan() {
    return useMutation({
        mutationFn: async (req: ServerSetupRequest) => unwrap(await planServerSetup(req), "Failed to check the setup"),
    })
}

export function useApplyServer() {
    const qc = useQueryClient()
    return useMutation({
        mutationFn: async (req: ServerSetupRequest) => unwrap(await applyServerSetup(req), "Failed to apply the setup"),
        onSuccess: (run) => qc.setQueryData(queryKeys.serverRun(), run),
    })
}

function serverRunInterval(run: ServerRun | undefined): number | false {
    return run?.phase === "done" || run?.phase === "failed" ? false : 1000
}

/** With `poll` it follows the run until it ends. */
export function useServerRun({ poll = false, enabled = true }: PollOptions = {}) {
    return useQuery({
        queryKey: queryKeys.serverRun(),
        queryFn: async () => unwrap(await getServerRun(), "Failed to read the setup"),
        enabled,
        refetchInterval: (query) => (poll ? serverRunInterval(query.state.data) : false),
        retry: false,
    })
}

/** Asks every 2 seconds until the first phone is in and opened a site. */
export function useFirstConnection(subscriptionId: number | null | undefined) {
    return useQuery({
        queryKey: queryKeys.serverFirst(subscriptionId ?? 0),
        queryFn: async () => unwrap(await getFirstConnection(subscriptionId!), "Failed to look for the phone"),
        enabled: !!subscriptionId,
        refetchInterval: (query) => (query.state.data?.connected && query.state.data.bytes > 0 ? false : 2000),
        retry: false,
    })
}
