import { getApiBaseUrl } from "@/lib/config"
import { ApiError, api, type ApiResponse } from "@/lib/api"
import type {
    AssignRoleRequest,
    LANConfig,
    LANDeviceList,
    LANView,
    NasNetVPN,
    NetworkApply,
    NetworkInterfaceView,
    PortMapRule,
    PortMapStatus,
    NetworkPlan,
    NetworkState,
    PoolStrategy,
    PortForward,
    Verdict,
    VerdictLevel,
    VPNPoolStatus,
    VPNProfile,
    VPNProfileInput,
    VPNRole,
    AddedWifi,
    AddedWifiRequest,
    WifiAPRequest,
    WifiClient,
    WifiNetwork,
    WireGuardConfig,
    RadioView,
} from "@/lib/types/network"
import type { RouterHealth } from "@/lib/types/health"
import i18n from "@/i18n"

export async function getNetworkInterfaces(): Promise<ApiResponse<NetworkInterfaceView[]>> {
    return api.get<NetworkInterfaceView[]>("/api/v1/network/interfaces")
}

export async function getNetworkState(): Promise<ApiResponse<NetworkState>> {
    return api.get<NetworkState>("/api/v1/network/state", 4000)
}

export async function getRouterHealth(): Promise<ApiResponse<RouterHealth>> {
    return api.get<RouterHealth>("/api/v1/network/health")
}

export async function setUplinkForce(ifName: string, state: "" | "up" | "down"): Promise<ApiResponse<{ state: string }>> {
    return api.put<{ state: string }>(`/api/v1/network/uplinks/${encodeURIComponent(ifName)}/force`, { state })
}

export async function planNetworkChange(req: AssignRoleRequest): Promise<ApiResponse<NetworkPlan>> {
    return api.post<NetworkPlan>("/api/v1/network/plan", req)
}

export async function applyNetworkChange(req: AssignRoleRequest): Promise<ApiResponse<NetworkApply>> {
    return api.post<NetworkApply>("/api/v1/network/apply", req)
}

export async function confirmNetworkApply(planId: number): Promise<ApiResponse<null>> {
    return api.post<null>("/api/v1/network/confirm", { plan_id: planId }, 5000)
}

export async function rollbackNetworkApply(planId?: number): Promise<ApiResponse<null>> {
    return api.post<null>("/api/v1/network/rollback", planId ? { plan_id: planId } : undefined)
}

export async function identifyInterface(key: string): Promise<ApiResponse<null>> {
    return api.post<null>(`/api/v1/network/interfaces/${encodeURIComponent(key)}/identify`)
}

export async function getLAN(): Promise<ApiResponse<LANView>> {
    return api.get<LANView>("/api/v1/network/lan")
}

export async function updateLAN(cfg: Partial<LANConfig>): Promise<ApiResponse<NetworkApply>> {
    return api.put<NetworkApply>("/api/v1/network/lan", cfg)
}

export async function getLANDevices(): Promise<ApiResponse<LANDeviceList>> {
    return api.get<LANDeviceList>("/api/v1/network/lan/devices")
}

/** An empty label removes the name. Ports are keyed the same way devices are. */
export async function setInterfaceLabel(key: string, label: string): Promise<ApiResponse<null>> {
    return api.put<null>(`/api/v1/network/interfaces/${encodeURIComponent(key)}`, { label })
}

/** An empty label removes the name. The MAC goes in the path, like an interface key. */
export async function setDeviceLabel(mac: string, label: string): Promise<ApiResponse<null>> {
    return api.put<null>(`/api/v1/network/lan/devices/${encodeURIComponent(mac)}/label`, { label })
}

export async function getPortForwards(): Promise<ApiResponse<PortForward[]>> {
    return api.get<PortForward[]>("/api/v1/network/port-forwards")
}

export type PortForwardInput = Omit<PortForward, "id"> & { id?: number; confirmed?: boolean }

export async function createPortForward(pf: PortForwardInput): Promise<ApiResponse<null>> {
    return api.post<null>("/api/v1/network/port-forwards", pf)
}

export async function updatePortForward(
    id: number,
    pf: PortForwardInput,
): Promise<ApiResponse<null>> {
    return api.put<null>(`/api/v1/network/port-forwards/${id}`, pf)
}

export async function deletePortForward(id: number): Promise<ApiResponse<null>> {
    return api.delete<null>(`/api/v1/network/port-forwards/${id}`)
}

/** Verdicts a rejected request came back with, so the UI names the rule. */
export function verdictsFromError(err: unknown): Verdict[] {
    if (!(err instanceof ApiError)) return []
    const body = err.body as { verdicts?: Verdict[] } | undefined
    return body?.verdicts ?? []
}

/** 409 means the change is permitted but needs a typed CONFIRM first. */
export function needsConfirm(err: unknown): boolean {
    return err instanceof ApiError && err.status === 409
}

/** Pre-check only; V27 on the server is the enforcement point. An empty
 *  uplink_key on either side means "any uplink", so it collides with everything. */
export function collidesLocally(
    existing: PortForward[],
    candidate: { proto: string; dport: number; uplink_key: string; id?: number },
): boolean {
    return existing.some(
        (e) =>
            e.id !== candidate.id &&
            e.enabled &&
            e.proto === candidate.proto &&
            e.dport === candidate.dport &&
            (e.uplink_key === "" ||
                candidate.uplink_key === "" ||
                e.uplink_key === candidate.uplink_key),
    )
}

const SEVERITY: Record<VerdictLevel, number> = { warn: 1, confirm: 2, reject: 3 }

export function verdictSeverity(level: VerdictLevel): number {
    return SEVERITY[level] ?? 0
}

/** Seconds left in the confirm window, floored at zero. */
export function remainingSeconds(deadlineUnix: number): number {
    return Math.max(0, deadlineUnix - Math.floor(Date.now() / 1000))
}

/**
 * The box may re-address itself mid-apply, so confirm goes to both the address
 * the operator is on and the one the plan moves it to. Deduplicated.
 */
export function confirmUrls(currentOrigin: string, altOrigin: string, basePath = getApiBaseUrl()): string[] {
    const path = `${basePath.replace(/\/$/, "")}/api/v1/network/confirm`
    const origins =
        altOrigin && altOrigin !== currentOrigin ? [currentOrigin, altOrigin] : [currentOrigin]
    return origins.map((o) => `${o.replace(/\/$/, "")}${path}`)
}

/** How long there is to keep a change, in seconds. */
export const CONFIRM_SECONDS = 90

type Waiting = Pick<NetworkApply, "confirm_deadline_unix" | "confirm_seconds_left">

/** The router's own count. Its clock is only asked when an older one sends no count, and only believed when it makes sense. */
export function secondsToConfirm({ confirm_seconds_left: seconds, confirm_deadline_unix: deadline }: Waiting): number {
    if (typeof seconds === "number") return seconds
    const left = remainingSeconds(deadline)
    return left > 0 && left <= CONFIRM_SECONDS + 5 ? left : CONFIRM_SECONDS
}

/** How a change ended. "unknown" when the router doesn't say. */
export type Ending = "kept" | "undone" | "unknown"

/** Undefined while it still waits for a yes. */
export function endingOf(state: NetworkState | null | undefined, planId: number): Ending | undefined {
    if (!state || state.pending_plan_id === planId) return undefined
    if (state.last_apply_id !== planId) return "unknown"
    return state.last_apply_phase === "confirmed" ? "kept" : state.last_apply_phase === "rolled_back" ? "undone" : "unknown"
}

/** Asks how it ended, after an answer that got lost or a click in another tab. */
export const askEnding = (planId: number): Promise<Ending | undefined> =>
    getNetworkState().then((res) => endingOf(res.data, planId), () => undefined)

/**
 * Retries confirm against every candidate origin until one succeeds or the
 * window closes. Per-origin errors are swallowed: an unreachable old address is
 * the expected case after a re-address.
 */
export async function confirmWithFallback(
    planId: number,
    seconds: number,
    altOrigin: string,
): Promise<Ending> {
    const urls = confirmUrls(window.location.origin, altOrigin)
    // not the wall clock: that one jumps when somebody sets it
    let end = performance.now() + seconds * 1000
    while (performance.now() < end) {
        for (const url of urls) {
            try {
                const res = await fetch(url, {
                    method: "POST",
                    credentials: "include",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ plan_id: planId }),
                    signal: AbortSignal.timeout(Math.min(4000, Math.max(1, Math.round(end - performance.now())))),
                })
                if (res.ok && (await res.json()).success === true) return "kept"
                // still working on it, and the time to keep it only starts after that
                if (res.status === 409) end = Math.max(end, performance.now() + CONFIRM_SECONDS * 1000)
                // kept or put back in another tab, unless the router is only busy
                if (res.status === 400) {
                    const state = await fetch(url.replace(/confirm$/, "state"), { credentials: "include", signal: AbortSignal.timeout(4000) })
                    const ending = endingOf((await state.json()).data, planId)
                    if (ending) return ending
                }
            } catch {
                // This origin is unreachable right now — try the other one.
            }
        }
        await new Promise((r) => setTimeout(r, 2000))
    }
    return "unknown"
}

export async function getVPNProfiles(): Promise<ApiResponse<VPNProfile[]>> {
    return api.get<VPNProfile[]>("/api/v1/network/vpn/profiles")
}

export async function createVPNProfile(input: VPNProfileInput): Promise<ApiResponse<VPNProfile>> {
    return api.post<VPNProfile>("/api/v1/network/vpn/profiles", input)
}

export async function updateVPNProfile(
    id: number,
    input: VPNProfileInput,
): Promise<ApiResponse<VPNProfile> & { apply?: NetworkApply | null }> {
    return api.put<VPNProfile>(`/api/v1/network/vpn/profiles/${id}`, input)
}

/** Null when it was off. One that is on goes in a change that waits to be kept. */
export async function deleteVPNProfile(id: number): Promise<ApiResponse<NetworkApply | null>> {
    return api.delete<NetworkApply | null>(`/api/v1/network/vpn/profiles/${id}`)
}

/** Whoever has the role gets this one's. */
export async function setVPNRole(id: number, role: VPNRole): Promise<ApiResponse<null>> {
    return api.patch<null>(`/api/v1/network/vpn/profiles/${id}/role`, { role })
}

export async function resetVPNTraffic(id: number): Promise<ApiResponse<null>> {
    return api.post<null>(`/api/v1/network/vpn/profiles/${id}/traffic/reset`)
}

/** A dry run: shows what the paste means without storing anything. */
export async function parseVPNInput(raw: string): Promise<ApiResponse<WireGuardConfig>> {
    return api.post<WireGuardConfig>("/api/v1/network/vpn/parse", { raw })
}

export async function generateVPNKeypair(): Promise<
    ApiResponse<{ private_key: string; public_key: string }>
> {
    return api.post<{ private_key: string; public_key: string }>("/api/v1/network/vpn/keypair")
}

export async function getNasNetVPN(): Promise<ApiResponse<NasNetVPN>> {
    return api.get<NasNetVPN>("/api/v1/network/vpn/nasnet")
}

/** Returns at once; the VPN it brings is off until someone turns it on. */
export async function claimNasNetVPN(): Promise<ApiResponse<NasNetVPN>> {
    return api.post<NasNetVPN>("/api/v1/network/vpn/nasnet/claim")
}

/** Gives up on one that never came. A NasNet VPN that is there can't be deleted. */
export async function stopNasNetVPN(): Promise<ApiResponse<null>> {
    return api.delete<null>("/api/v1/network/vpn/nasnet")
}

/** Rewrites routes and the firewall, so it arms the dead-man. */
export async function enableVPNProfile(id: number, role?: VPNRole): Promise<ApiResponse<NetworkApply>> {
    return api.post<NetworkApply>(`/api/v1/network/vpn/profiles/${id}/enable`, role && { role })
}

/** Turns this VPN on and all the others off, in one change. */
export async function swapVPNProfile(id: number, confirmed: boolean): Promise<ApiResponse<NetworkApply>> {
    return api.post<NetworkApply>(`/api/v1/network/vpn/profiles/${id}/use`, { confirmed })
}

export async function disableVPNProfile(id: number): Promise<ApiResponse<NetworkApply>> {
    return api.post<NetworkApply>(`/api/v1/network/vpn/profiles/${id}/disable`)
}

/** Empty uplinkKey clears the pin and hands the tunnel back to the deal. */
export async function setVPNProfileTransport(
    id: number,
    uplinkKey: string,
): Promise<ApiResponse<null>> {
    return api.patch<null>(`/api/v1/network/vpn/profiles/${id}/transport`, {
        uplink_key: uplinkKey,
    })
}

/** spread, order or fastest. */
export async function setVPNPoolStrategy(strategy: PoolStrategy): Promise<ApiResponse<null>> {
    return api.patch<null>("/api/v1/network/vpn/pool/strategy", { strategy })
}

export async function getVPNStatus(): Promise<ApiResponse<VPNPoolStatus>> {
    return api.get<VPNPoolStatus>("/api/v1/network/vpn/status")
}

export async function getRadios(): Promise<ApiResponse<RadioView[]>> {
    return api.get<RadioView[]>("/api/v1/network/wifi/radios")
}

/** Starts a beacon and enslaves a port to the bridge, so it arms the dead-man. */
export async function enableAP(req: WifiAPRequest): Promise<ApiResponse<NetworkApply>> {
    return api.put<NetworkApply>("/api/v1/network/wifi/ap", req)
}

export async function disableWifi(key: string): Promise<ApiResponse<NetworkApply>> {
    return api.delete<NetworkApply>(`/api/v1/network/wifi/${encodeURIComponent(key)}`)
}

/** For the join code. The backend writes each read to the audit log. */
export async function getWifiPassword(key: string): Promise<ApiResponse<{ ssid: string; psk: string }>> {
    return api.get<{ ssid: string; psk: string }>(`/api/v1/network/wifi/${encodeURIComponent(key)}/password`)
}

/** Every card that makes the home Wi-Fi, in one change. */
export async function disableHomeWifi(): Promise<ApiResponse<NetworkApply>> {
    return api.delete<NetworkApply>("/api/v1/network/wifi/ap")
}

export async function getWifiNetworks(): Promise<ApiResponse<AddedWifi[]>> {
    return api.get<AddedWifi[]>("/api/v1/network/wifi-networks")
}

/** Adds one, or changes the one with this number. An empty password keeps the stored one. */
export async function saveWifiNetwork(id: number | null, req: AddedWifiRequest & { psk: string }): Promise<ApiResponse<NetworkApply>> {
    return id === null ? api.post<NetworkApply>("/api/v1/network/wifi-networks", req) : api.put<NetworkApply>(`/api/v1/network/wifi-networks/${id}`, req)
}

export async function deleteWifiNetwork(id: number): Promise<ApiResponse<NetworkApply>> {
    return api.delete<NetworkApply>(`/api/v1/network/wifi-networks/${id}`)
}

export async function getWifiNetworkPassword(id: number): Promise<ApiResponse<{ ssid: string; psk: string }>> {
    return api.get<{ ssid: string; psk: string }>(`/api/v1/network/wifi-networks/${id}/password`)
}

export async function getWifiClients(): Promise<ApiResponse<WifiClient[]>> {
    return api.get<WifiClient[]>("/api/v1/network/wifi-networks/clients")
}

/** Read-only: iwd scans, nothing on the box changes. */
export async function scanWifi(key: string): Promise<ApiResponse<WifiNetwork[]>> {
    return api.post<WifiNetwork[]>(`/api/v1/network/wifi/scan/${encodeURIComponent(key)}`)
}

/** Looking for a hidden network takes the box half a minute. */
export const WIFI_JOIN_MS = 60_000

/** Joining a network can cost the box its reachability, so it arms the dead-man. */
export async function connectWifi(
    key: string,
    ssid: string,
    psk: string,
): Promise<ApiResponse<NetworkApply>> {
    return api.post<NetworkApply>(`/api/v1/network/wifi/connect/${encodeURIComponent(key)}`, {
        ssid,
        psk,
    }, WIFI_JOIN_MS)
}

/** Four bars from dBm. -55 and above is full, below -90 is empty. */
export function signalBars(dbm: number): number {
    if (dbm >= -55) return 4
    if (dbm >= -67) return 3
    if (dbm >= -80) return 2
    if (dbm >= -90) return 1
    return 0
}

/** The one-radio-one-role consequence, stated plainly. "" when nothing to explain. */
export function describeRadioTradeoff(
    radio: RadioView,
    assignableInterfaces: number,
    radioCount: number,
): string {
    if (radio.sibling_role) {
        return i18n.t("lib:wifi.siblingRole", { phy: radio.phy, role: radio.sibling_role })
    }
    if (assignableInterfaces <= 2 && radioCount <= 1) {
        return i18n.t("lib:wifi.oneRadio")
    }
    return ""
}

export async function getPortMapStatus(): Promise<ApiResponse<PortMapStatus>> {
    return api.get<PortMapStatus>("/api/v1/network/portmap/status")
}

export async function probePortMap(): Promise<ApiResponse<null>> {
    return api.post<null>("/api/v1/network/portmap/probe", {})
}

export async function getPortMapRules(): Promise<ApiResponse<PortMapRule[]>> {
    return api.get<PortMapRule[]>("/api/v1/network/portmap/rules")
}

export type PortMapRuleInput = Omit<PortMapRule, "id"> & { id?: number; confirmed?: boolean }

export async function createPortMapRule(r: PortMapRuleInput): Promise<ApiResponse<null>> {
    return api.post<null>("/api/v1/network/portmap/rules", r)
}

export async function updatePortMapRule(id: number, r: PortMapRuleInput): Promise<ApiResponse<null>> {
    return api.put<null>(`/api/v1/network/portmap/rules/${id}`, r)
}

export async function deletePortMapRule(id: number): Promise<ApiResponse<null>> {
    return api.delete<null>(`/api/v1/network/portmap/rules/${id}`)
}
