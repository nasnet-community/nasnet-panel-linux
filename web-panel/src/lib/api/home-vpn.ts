import { api, type ApiResponse } from "@/lib/api"
import type {
    HomeVPNCheck,
    HomeVPNCheckRequest,
    HomeVPNFirst,
    HomeVPNLink,
    HomeVPNPerson,
    HomeVPNPersonChange,
    NewHomeVPNPerson,
    HomeVPNRemoved,
    HomeVPNRun,
    HomeVPNSites,
    HomeVPNView,
    PanelAccess,
    RemoveVPS,
    VPNServerRequest,
    VPSLogin,
} from "@/lib/types/home-vpn"

// Polled calls give up early, so one lost answer doesn't hold up the next try.
const POLL_TIMEOUT_MS = 4000
// The router answers when the change is done. It gives itself three minutes, with a VPS that may be silent.
const CHANGE_TIMEOUT_MS = 200_000

const BASE = "/api/v1/home-vpn"

export async function getHomeVPN(): Promise<ApiResponse<HomeVPNView>> {
    return api.get<HomeVPNView>(BASE, 8000)
}

/** Changes nothing on the router. A password in it is sent once and never kept here. */
export async function startHomeVPNCheck(req: HomeVPNCheckRequest): Promise<ApiResponse<{ id: string }>> {
    return api.post<{ id: string }>(`${BASE}/check`, req)
}

export async function getHomeVPNCheck(): Promise<ApiResponse<HomeVPNCheck>> {
    return api.get<HomeVPNCheck>(`${BASE}/check`, POLL_TIMEOUT_MS)
}

/** Stops the check and forgets the login. */
export async function stopHomeVPNCheck(): Promise<ApiResponse<null>> {
    return api.delete<null>(`${BASE}/check`)
}

export async function getHomeVPNRun(): Promise<ApiResponse<HomeVPNRun>> {
    return api.get<HomeVPNRun>(`${BASE}/run`, POLL_TIMEOUT_MS)
}

/** Without the wizard, and to change the way. 409 while a job runs. */
export async function setUpHomeVPN(req: VPNServerRequest): Promise<ApiResponse<HomeVPNRun>> {
    return api.post<HomeVPNRun>(`${BASE}/set-up`, req, CHANGE_TIMEOUT_MS)
}

/** Without a login it is refused with vps_login_gone when one is needed. */
export async function retryHomeVPN(login?: VPSLogin): Promise<ApiResponse<HomeVPNRun>> {
    return api.post<HomeVPNRun>(`${BASE}/retry`, login ? { login } : {}, CHANGE_TIMEOUT_MS)
}

/** Drops a change that stopped. The server that works isn't touched. 409 while a job runs. */
export async function leaveHomeVPNRun(): Promise<ApiResponse<null>> {
    return api.delete<null>(`${BASE}/run`, undefined, CHANGE_TIMEOUT_MS)
}

export async function turnHomeVPN(on: boolean): Promise<ApiResponse<HomeVPNView>> {
    return api.put<HomeVPNView>(`${BASE}/on`, { on }, CHANGE_TIMEOUT_MS)
}

/** An own domain, or "" for the address. The answer can carry a warning when the name leads elsewhere. */
export async function setHomeVPNHost(host: string): Promise<ApiResponse<HomeVPNView>> {
    return api.put<HomeVPNView>(`${BASE}/host`, { host }, CHANGE_TIMEOUT_MS)
}

export async function searchHomeVPNSites(): Promise<ApiResponse<null>> {
    return api.post<null>(`${BASE}/sites`, {})
}

export async function getHomeVPNSites(): Promise<ApiResponse<HomeVPNSites>> {
    return api.get<HomeVPNSites>(`${BASE}/sites`, POLL_TIMEOUT_MS)
}

/** Codes handed out before keep working. */
export async function setHomeVPNSite(name: string): Promise<ApiResponse<HomeVPNView>> {
    return api.put<HomeVPNView>(`${BASE}/site`, { name }, CHANGE_TIMEOUT_MS)
}

export async function addHomeVPNPerson(person: NewHomeVPNPerson): Promise<ApiResponse<HomeVPNPerson & HomeVPNLink>> {
    return api.post<HomeVPNPerson & HomeVPNLink>(`${BASE}/people`, person, CHANGE_TIMEOUT_MS)
}

export async function changeHomeVPNPerson(subscriptionId: number, change: HomeVPNPersonChange): Promise<ApiResponse<HomeVPNPerson>> {
    return api.patch<HomeVPNPerson>(`${BASE}/people/${subscriptionId}`, change, CHANGE_TIMEOUT_MS)
}

/** The old link stops working. */
export async function replaceHomeVPNLink(subscriptionId: number): Promise<ApiResponse<HomeVPNLink>> {
    return api.post<HomeVPNLink>(`${BASE}/people/${subscriptionId}/new-link`, {}, CHANGE_TIMEOUT_MS)
}

/** Reading it counts as handing it out: needs_new_code is cleared. */
export async function getHomeVPNLink(subscriptionId: number): Promise<ApiResponse<HomeVPNLink>> {
    return api.get<HomeVPNLink>(`${BASE}/people/${subscriptionId}/link`)
}

export async function turnHomeVPNPerson(subscriptionId: number, on: boolean): Promise<ApiResponse<HomeVPNPerson>> {
    return api.put<HomeVPNPerson>(`${BASE}/people/${subscriptionId}`, { on }, CHANGE_TIMEOUT_MS)
}

export async function removeHomeVPNPerson(subscriptionId: number): Promise<ApiResponse<null>> {
    return api.delete<null>(`${BASE}/people/${subscriptionId}`, undefined, CHANGE_TIMEOUT_MS)
}

export async function getHomeVPNFirst(subscriptionId: number): Promise<ApiResponse<HomeVPNFirst>> {
    return api.get<HomeVPNFirst>(`${BASE}/first?subscription_id=${subscriptionId}`, POLL_TIMEOUT_MS)
}

export async function removeHomeVPN(vps: RemoveVPS): Promise<ApiResponse<HomeVPNRemoved>> {
    return api.delete<HomeVPNRemoved>(BASE, { vps }, CHANGE_TIMEOUT_MS)
}

/** Somebody cleaned the VPS, or doesn't want to hear of it any more. */
export async function forgetLeftOnVPS(): Promise<ApiResponse<null>> {
    return api.delete<null>(`${BASE}/left`)
}

/** 409 with a confirm verdict when it would shut this browser out. */
export async function setPanelAccess(homeOnly: boolean, confirmed = false): Promise<ApiResponse<PanelAccess>> {
    return api.put<PanelAccess>("/api/v1/network/panel-access", { home_only: homeOnly, confirmed })
}
