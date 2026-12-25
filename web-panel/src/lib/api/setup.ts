import { api, type ApiResponse } from "@/lib/api"
import { WIFI_JOIN_MS } from "@/lib/api/network"
import type {
    DetectView,
    DomainCheck,
    FirstConnection,
    NetworkHistory,
    NetworkOverview,
    OpenPortRequest,
    OpenPortResult,
    PanelMode,
    ServerAddress,
    ServerCertificate,
    ServerOverview,
    ServerPlan,
    ServerRun,
    ServerSetupRequest,
    SetupPlan,
    SetupRequest,
    SetupRun,
    SetupView,
    SetupWifiJoin,
    SetupWifiNetwork,
    SetWizardRequest,
} from "@/lib/types/setup"

// Polled calls give up early, so one lost answer doesn't hold up the next try.
const POLL_TIMEOUT_MS = 4000

export async function getSetup(): Promise<ApiResponse<SetupView>> {
    return api.get<SetupView>("/api/v1/setup", 8000)
}

export async function setPanelMode(mode: PanelMode): Promise<ApiResponse<SetupView>> {
    return api.put<SetupView>("/api/v1/setup/mode", { mode })
}

export async function setWizard(req: SetWizardRequest): Promise<ApiResponse<SetupView>> {
    return api.put<SetupView>("/api/v1/setup/wizard", req)
}

/** Needs no login: 410 when nothing waits, 403 for a wrong token. */
export async function confirmSetupByToken(token: string): Promise<ApiResponse<{ kept: boolean }>> {
    return api.post<{ kept: boolean }>("/api/v1/setup/confirm", { token }, 8000)
}

export async function startDetect(force = false): Promise<ApiResponse<DetectView>> {
    return api.post<DetectView>("/api/v1/network/setup/detect", { force })
}

export async function getDetect(): Promise<ApiResponse<DetectView>> {
    return api.get<DetectView>("/api/v1/network/setup/detect", POLL_TIMEOUT_MS)
}

export async function scanSetupWifi(interfaceId: number): Promise<ApiResponse<{ networks: SetupWifiNetwork[] }>> {
    return api.post<{ networks: SetupWifiNetwork[] }>("/api/v1/network/setup/wifi/scan", { interface_id: interfaceId })
}

export async function joinSetupWifi(req: SetupWifiJoin): Promise<ApiResponse<null>> {
    return api.post<null>("/api/v1/network/setup/wifi/join", req, WIFI_JOIN_MS)
}

export async function leaveSetupWifi(): Promise<ApiResponse<null>> {
    return api.delete<null>("/api/v1/network/setup/wifi/join")
}

/** Checks only, so it's fine to call while someone types. */
export async function planSetup(req: SetupRequest): Promise<ApiResponse<SetupPlan>> {
    return api.post<SetupPlan>("/api/v1/network/setup/plan", req)
}

export async function applySetup(req: SetupRequest): Promise<ApiResponse<SetupRun>> {
    return api.post<SetupRun>("/api/v1/network/setup/apply", req)
}

export async function getSetupRun(): Promise<ApiResponse<SetupRun>> {
    return api.get<SetupRun>("/api/v1/network/setup/run", POLL_TIMEOUT_MS)
}

export async function confirmSetup(planId: number): Promise<ApiResponse<null>> {
    return api.post<null>("/api/v1/network/setup/confirm", { plan_id: planId }, 5000)
}

export async function undoSetup(): Promise<ApiResponse<null>> {
    return api.post<null>("/api/v1/network/setup/undo")
}

/** What is set up now, in the shape the wizard starts from. */
export async function getCurrentSetup(): Promise<ApiResponse<SetupRequest>> {
    return api.get<SetupRequest>("/api/v1/network/setup/current")
}

export async function getNetworkOverview(): Promise<ApiResponse<NetworkOverview>> {
    return api.get<NetworkOverview>("/api/v1/network/overview", 8000)
}

export async function getNetworkHistory(hours: number): Promise<ApiResponse<NetworkHistory>> {
    return api.get<NetworkHistory>(`/api/v1/network/history?hours=${hours}`)
}

/** Answers with the next try after this one, null when the VPN works. 409 when none is on. */
export async function retryVPN(): Promise<ApiResponse<{ next_try_unix: number; every_seconds: number } | null>> {
    return api.post<{ next_try_unix: number; every_seconds: number } | null>("/api/v1/network/vpn/retry")
}

export async function getServerOverview(): Promise<ApiResponse<ServerOverview>> {
    return api.get<ServerOverview>("/api/v1/setup/server/overview", 8000)
}

export async function getServerAddress(): Promise<ApiResponse<ServerAddress>> {
    return api.get<ServerAddress>("/api/v1/setup/server/address")
}

export async function checkDomain(domain: string): Promise<ApiResponse<DomainCheck>> {
    return api.post<DomainCheck>("/api/v1/setup/server/domain", { domain })
}

export async function planServerSetup(req: ServerSetupRequest): Promise<ApiResponse<ServerPlan>> {
    return api.post<ServerPlan>("/api/v1/setup/server/plan", req)
}

export async function applyServerSetup(req: ServerSetupRequest): Promise<ApiResponse<ServerRun>> {
    return api.post<ServerRun>("/api/v1/setup/server/apply", req)
}

export async function getServerRun(): Promise<ApiResponse<ServerRun>> {
    return api.get<ServerRun>("/api/v1/setup/server/run", POLL_TIMEOUT_MS)
}

/** Opens the port in this server's own firewall. */
export async function openServerPort(req: OpenPortRequest): Promise<ApiResponse<OpenPortResult>> {
    return api.post<OpenPortResult>("/api/v1/setup/server/open-port", req)
}

/** Gets a certificate, or renews the one that ran out. Opens port 80 for it. 409 while one is under way. */
export async function makeServerCertificate(domain: string): Promise<ApiResponse<ServerCertificate>> {
    return api.post<ServerCertificate>("/api/v1/setup/server/certificate", { domain }, 250_000)
}

export async function getFirstConnection(subscriptionId: number): Promise<ApiResponse<FirstConnection>> {
    return api.get<FirstConnection>(`/api/v1/setup/server/first?subscription_id=${subscriptionId}`, POLL_TIMEOUT_MS)
}
