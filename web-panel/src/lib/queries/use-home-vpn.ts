import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query"
import {
    addHomeVPNPerson,
    changeHomeVPNPerson,
    forgetLeftOnVPS,
    getHomeVPN,
    getHomeVPNCheck,
    getHomeVPNFirst,
    getHomeVPNLink,
    getHomeVPNRun,
    getHomeVPNSites,
    leaveHomeVPNRun,
    removeHomeVPN,
    removeHomeVPNPerson,
    replaceHomeVPNLink,
    retryHomeVPN,
    searchHomeVPNSites,
    setHomeVPNHost,
    setHomeVPNSite,
    setPanelAccess,
    setUpHomeVPN,
    startHomeVPNCheck,
    stopHomeVPNCheck,
    turnHomeVPN,
    turnHomeVPNPerson,
} from "@/lib/api/home-vpn"
import type { ApiResponse } from "@/lib/api"
import { queryKeys } from "@/lib/queries/keys"
import { useMode } from "@/lib/queries/use-setup"
import type {
    HomeVPNCheck,
    HomeVPNCheckRequest,
    HomeVPNPersonChange,
    HomeVPNRun,
    HomeVPNSites,
    HomeVPNView,
    NewHomeVPNPerson,
    RemoveVPS,
    VPNServerRequest,
    VPSLogin,
} from "@/lib/types/home-vpn"

function unwrap<T>(res: ApiResponse<T>, fallback: string): T {
    if (!res.success) throw new Error(res.error || fallback)
    return res.data as T
}

interface PollOptions {
    poll?: boolean
    enabled?: boolean
}

const refreshView = (qc: QueryClient) => qc.invalidateQueries({ queryKey: queryKeys.homeVPNView() })
const storeView = (qc: QueryClient, view: HomeVPNView) => qc.setQueryData(queryKeys.homeVPNView(), view)

// ── The view ─────────────────────────────────────────────────────────────

/** With `poll` it is read every 10 seconds, for the tab and the dashboard. */
export function useHomeVPN({ poll = false, enabled = true }: PollOptions = {}) {
    return useQuery({
        queryKey: queryKeys.homeVPNView(),
        queryFn: async () => unwrap(await getHomeVPN(), "Failed to read the VPN server"),
        enabled,
        staleTime: 5 * 1000,
        refetchInterval: poll ? 10 * 1000 : false,
        retry: false,
    })
}

/** Whether the tab is there: also while a VPS still has to be cleaned. A VPN server has no router, so it isn't asked. */
export function useHasHomeVPN(): boolean {
    const { role, known } = useMode()
    const { data } = useHomeVPN({ enabled: known && role === "router" })
    return !!data?.state && (data.state !== "not_set_up" || !!data.left_on_vps)
}

export function useTurnHomeVPN() {
    const qc = useQueryClient()
    return useMutation({
        mutationFn: async (on: boolean) => unwrap(await turnHomeVPN(on), "Failed to turn the VPN server on or off"),
        onSuccess: (view) => storeView(qc, view),
    })
}

/** `verdicts` says when the name doesn't lead here. It is saved all the same. */
export function useSetHomeVPNHost() {
    const qc = useQueryClient()
    return useMutation({
        mutationFn: async (host: string) => {
            const res = await setHomeVPNHost(host)
            return { view: unwrap(res, "Failed to save the address"), verdicts: res.verdicts ?? [], warning: res.warning }
        },
        onSuccess: ({ view }) => storeView(qc, view),
    })
}

export function useRemoveHomeVPN() {
    const qc = useQueryClient()
    return useMutation({
        mutationFn: async (vps: RemoveVPS) => unwrap(await removeHomeVPN(vps), "Failed to remove the VPN server"),
        onSuccess: () => void qc.invalidateQueries({ queryKey: queryKeys.homeVPN }),
    })
}

export function useForgetLeftOnVPS() {
    const qc = useQueryClient()
    return useMutation({
        mutationFn: async () => unwrap(await forgetLeftOnVPS(), "Failed to hide the notice"),
        onSuccess: () => refreshView(qc),
    })
}

// ── The check ────────────────────────────────────────────────────────────

/** Every second until it is done. */
export function homeVPNCheckInterval(check: HomeVPNCheck | undefined): number | false {
    return check?.state === "done" || check?.state === "idle" ? false : 1000
}

export function useHomeVPNCheck({ poll = false, enabled = true }: PollOptions = {}) {
    return useQuery({
        queryKey: queryKeys.homeVPNCheck(),
        queryFn: async () => unwrap(await getHomeVPNCheck(), "Failed to read the check"),
        enabled,
        // Another check may have run since.
        staleTime: 0,
        refetchInterval: (query) => (poll ? homeVPNCheckInterval(query.state.data) : false),
        retry: false,
    })
}

// The last answer belongs to another question.
const forgetCheck = (qc: QueryClient) => qc.resetQueries({ queryKey: queryKeys.homeVPNCheck() })

/** Pending until the first answer about this check is there. */
export function useStartHomeVPNCheck() {
    const qc = useQueryClient()
    return useMutation({
        mutationFn: async (req: HomeVPNCheckRequest) => unwrap(await startHomeVPNCheck(req), "Failed to start the check"),
        onSuccess: () => forgetCheck(qc),
        // The password is in what was sent.
        gcTime: 0,
    })
}

export function useStopHomeVPNCheck() {
    const qc = useQueryClient()
    return useMutation({
        mutationFn: async () => unwrap(await stopHomeVPNCheck(), "Failed to stop the check"),
        onSuccess: () => forgetCheck(qc),
    })
}

// ── The job ──────────────────────────────────────────────────────────────

/** Every second while it works or is about to. The other phases wait for somebody. */
export function homeVPNRunInterval(run: HomeVPNRun | undefined): number | false {
    return !run || run.phase === "held" || run.phase === "working" ? 1000 : false
}

/** With `poll` it follows the job until it ends, through lost connections too. */
export function useHomeVPNRun({ poll = false, enabled = true }: PollOptions = {}) {
    const qc = useQueryClient()
    return useQuery({
        queryKey: queryKeys.homeVPNRun(),
        queryFn: async () => {
            const before = qc.getQueryData<HomeVPNRun>(queryKeys.homeVPNRun())
            const run = unwrap(await getHomeVPNRun(), "Failed to read the setup of the VPN server")
            // The tab, the dashboard and the settings read the view.
            if (before && before.phase !== run.phase) void refreshView(qc)
            return run
        },
        enabled,
        staleTime: 0,
        refetchInterval: (query) => (poll ? homeVPNRunInterval(query.state.data) : false),
        retry: false,
    })
}

function storeRun(qc: QueryClient, run: HomeVPNRun) {
    qc.setQueryData(queryKeys.homeVPNRun(), run)
    void refreshView(qc)
}

/** Also changes the way. A refused one throws; verdictsFromError() from lib/api/network says why. */
export function useSetUpHomeVPN() {
    const qc = useQueryClient()
    return useMutation({
        mutationFn: async (req: VPNServerRequest) => unwrap(await setUpHomeVPN(req), "Failed to set up the VPN server"),
        onSuccess: (run) => storeRun(qc, run),
    })
}

export function useRetryHomeVPN() {
    const qc = useQueryClient()
    return useMutation({
        mutationFn: async (login: VPSLogin | undefined) => unwrap(await retryHomeVPN(login), "Failed to try again"),
        onSuccess: (run) => storeRun(qc, run),
        gcTime: 0,
    })
}

/** The view loses its `stopped` with it. */
export function useLeaveHomeVPNRun() {
    const qc = useQueryClient()
    return useMutation({
        mutationFn: async () => unwrap(await leaveHomeVPNRun(), "Failed to drop the change"),
        onSuccess: () => {
            void qc.invalidateQueries({ queryKey: queryKeys.homeVPNRun() })
            return refreshView(qc)
        },
    })
}

/** Asks every 2 seconds until the first phone is in and opened a site. */
export function useHomeVPNFirst(subscriptionId: number | null | undefined) {
    return useQuery({
        queryKey: queryKeys.homeVPNFirst(subscriptionId ?? 0),
        queryFn: async () => unwrap(await getHomeVPNFirst(subscriptionId!), "Failed to look for the phone"),
        enabled: !!subscriptionId,
        refetchInterval: (query) => (query.state.data?.connected && query.state.data.bytes > 0 ? false : 2000),
        retry: false,
    })
}

// ── The site ─────────────────────────────────────────────────────────────

export function homeVPNSitesInterval(sites: HomeVPNSites | undefined): number | false {
    return sites?.state === "done" || sites?.state === "idle" ? false : 1000
}

export function useHomeVPNSites({ poll = false, enabled = true }: PollOptions = {}) {
    return useQuery({
        queryKey: queryKeys.homeVPNSites(),
        queryFn: async () => unwrap(await getHomeVPNSites(), "Failed to read the sites"),
        enabled,
        staleTime: 0,
        refetchInterval: (query) => (poll ? homeVPNSitesInterval(query.state.data) : false),
        retry: false,
    })
}

export function useSearchHomeVPNSites() {
    const qc = useQueryClient()
    return useMutation({
        mutationFn: async () => unwrap(await searchHomeVPNSites(), "Failed to look for sites"),
        onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.homeVPNSites() }),
    })
}

export function useSetHomeVPNSite() {
    const qc = useQueryClient()
    return useMutation({
        mutationFn: async (name: string) => unwrap(await setHomeVPNSite(name), "Failed to change the site"),
        onSuccess: (view) => storeView(qc, view),
    })
}

// ── People ───────────────────────────────────────────────────────────────

export function useAddHomeVPNPerson() {
    const qc = useQueryClient()
    return useMutation({
        mutationFn: async (person: NewHomeVPNPerson) => unwrap(await addHomeVPNPerson(person), "Failed to add the person"),
        onSuccess: () => void refreshView(qc),
    })
}

export function useChangeHomeVPNPerson() {
    const qc = useQueryClient()
    return useMutation({
        mutationFn: async ({ id, change }: { id: number; change: HomeVPNPersonChange }) => unwrap(await changeHomeVPNPerson(id, change), "Failed to change the person"),
        onSuccess: () => refreshView(qc),
    })
}

export function useReplaceHomeVPNLink() {
    const qc = useQueryClient()
    return useMutation({
        mutationFn: async (subscriptionId: number) => unwrap(await replaceHomeVPNLink(subscriptionId), "Failed to replace the link"),
        onSuccess: () => void refreshView(qc),
    })
}

/** Reading a link counts as handing it out, so it is read once and only when it is shown. */
export function useHomeVPNLink(subscriptionId: number | null | undefined) {
    const qc = useQueryClient()
    return useQuery({
        queryKey: queryKeys.homeVPNLink(subscriptionId ?? 0),
        queryFn: async () => {
            const link = unwrap(await getHomeVPNLink(subscriptionId!), "Failed to read the link")
            void refreshView(qc)
            return link
        },
        enabled: !!subscriptionId,
        staleTime: Infinity,
        gcTime: 0,
        retry: false,
    })
}

export function useTurnHomeVPNPerson() {
    const qc = useQueryClient()
    return useMutation({
        mutationFn: async ({ id, on }: { id: number; on: boolean }) => unwrap(await turnHomeVPNPerson(id, on), "Failed to change the person"),
        onSuccess: () => void refreshView(qc),
    })
}

export function useRemoveHomeVPNPerson() {
    const qc = useQueryClient()
    return useMutation({
        mutationFn: async (subscriptionId: number) => unwrap(await removeHomeVPNPerson(subscriptionId), "Failed to remove the person"),
        onSuccess: () => void refreshView(qc),
    })
}

// ── The panel login ──────────────────────────────────────────────────────

/** needsConfirm() from lib/api/network tells a refusal that a second yes gets past. */
export function useSetPanelAccess() {
    const qc = useQueryClient()
    return useMutation({
        mutationFn: async ({ homeOnly, confirmed }: { homeOnly: boolean; confirmed?: boolean }) =>
            unwrap(await setPanelAccess(homeOnly, confirmed), "Failed to change who can open the panel"),
        onSuccess: () => void qc.invalidateQueries({ queryKey: queryKeys.networkLAN() }),
    })
}
