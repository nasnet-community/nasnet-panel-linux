import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
    applyNetworkChange,
    claimNasNetVPN,
    confirmNetworkApply,
    createPortForward,
    createVPNProfile,
    deletePortForward,
    deleteVPNProfile,
    generateVPNKeypair,
    getLAN,
    getLANDevices,
    getNasNetVPN,
    getNetworkInterfaces,
    getNetworkState,
    getPortForwards,
    getPortMapRules,
    getPortMapStatus,
    probePortMap,
    createPortMapRule,
    updatePortMapRule,
    deletePortMapRule,
    type PortMapRuleInput,
    getRadios,
    getVPNProfiles,
    getVPNStatus,
    getWifiClients,
    getWifiNetworkPassword,
    getWifiNetworks,
    getWifiPassword,
    parseVPNInput,
    planNetworkChange,
    rollbackNetworkApply,
    scanWifi,
    setDeviceLabel,
    setInterfaceLabel,
    setVPNRole,
    setVPNPoolStrategy,
    resetVPNTraffic,
    setVPNProfileTransport,
    stopNasNetVPN,
    updateVPNProfile,
    updatePortForward,
    type PortForwardInput,
} from "@/lib/api/network"
import { queryKeys } from "@/lib/queries/keys"
import type {
    AssignRoleRequest,
    PoolStrategy,
    VPNProfileInput,
    VPNRole,
} from "@/lib/types/network"

/** Router mode off 404s every route; not worth retrying, so the page can hide. */
export function useNetworkInterfaces(enabled = true) {
    return useQuery({
        queryKey: queryKeys.networkInterfaces(),
        queryFn: async () => {
            const res = await getNetworkInterfaces()
            if (!res.success) throw new Error(res.error || "Failed to fetch interfaces")
            return res.data!
        },
        enabled,
        staleTime: 10 * 1000,
        // A cable can move while the page is open.
        refetchInterval: 10 * 1000,
        refetchIntervalInBackground: false,
        retry: false,
    })
}

export function useNetworkState(enabled = true) {
    return useQuery({
        queryKey: queryKeys.networkState(),
        queryFn: async () => {
            const res = await getNetworkState()
            if (!res.success) throw new Error(res.error || "Failed to fetch network state")
            return res.data!
        },
        enabled,
        staleTime: 5 * 1000,
        refetchInterval: 15 * 1000,
        retry: false,
    })
}

export function usePlanNetworkChange() {
    return useMutation({
        mutationFn: async (req: AssignRoleRequest) => {
            const res = await planNetworkChange(req)
            if (!res.success) throw new Error(res.error || "Failed to plan the change")
            return res.data!
        },
    })
}

export function useApplyNetworkChange() {
    const qc = useQueryClient()
    return useMutation({
        mutationFn: async (req: AssignRoleRequest) => {
            const res = await applyNetworkChange(req)
            if (!res.success) throw new Error(res.error || "Failed to apply the change")
            return res.data!
        },
        onSuccess: () => {
            void qc.invalidateQueries({ queryKey: queryKeys.network })
        },
    })
}

export function useConfirmNetworkApply() {
    const qc = useQueryClient()
    return useMutation({
        mutationFn: async (planId: number) => {
            const res = await confirmNetworkApply(planId)
            if (!res.success) throw new Error(res.error || "Failed to confirm")
            return res.data
        },
        onSuccess: () => {
            void qc.invalidateQueries({ queryKey: queryKeys.network })
        },
    })
}

export function useRollbackNetworkApply() {
    const qc = useQueryClient()
    return useMutation({
        mutationFn: async (planId?: number) => {
            const res = await rollbackNetworkApply(planId)
            if (!res.success) throw new Error(res.error || "Failed to roll back")
            return res.data
        },
        onSuccess: () => {
            void qc.invalidateQueries({ queryKey: queryKeys.network })
        },
    })
}

export function useLAN(enabled = true) {
    return useQuery({
        queryKey: queryKeys.networkLAN(),
        queryFn: async () => {
            const res = await getLAN()
            if (!res.success) throw new Error(res.error || "Failed to fetch the LAN config")
            return res.data!
        },
        enabled,
        staleTime: 10 * 1000,
        retry: false,
    })
}

/** Polls while the tab is visible. Arrivals land on the device's first frame;
 *  departures wait out the bridge ageing time, so a faster poll buys nothing. */
export function useLANDevices(enabled = true) {
    return useQuery({
        queryKey: queryKeys.networkLANDevices(),
        queryFn: async () => {
            const res = await getLANDevices()
            if (!res.success) throw new Error(res.error || "Failed to read the connected devices")
            return res.data!
        },
        enabled,
        refetchInterval: enabled ? 10 * 1000 : false,
        refetchIntervalInBackground: false,
        staleTime: 5 * 1000,
        retry: false,
    })
}

export function useSetInterfaceLabel() {
    const qc = useQueryClient()
    return useMutation({
        mutationFn: async ({ key, label }: { key: string; label: string }) => {
            const res = await setInterfaceLabel(key, label)
            if (!res.success) throw new Error(res.error || "Failed to save the name")
            return res.data
        },
        onSuccess: () => {
            // The name shows on the ports table, the health cards and the pool's via column.
            void qc.invalidateQueries({ queryKey: queryKeys.networkInterfaces() })
            void qc.invalidateQueries({ queryKey: queryKeys.networkState() })
            void qc.invalidateQueries({ queryKey: queryKeys.networkVPNStatus() })
        },
    })
}

export function useSetDeviceLabel() {
    const qc = useQueryClient()
    return useMutation({
        mutationFn: async ({ mac, label }: { mac: string; label: string }) => {
            const res = await setDeviceLabel(mac, label)
            if (!res.success) throw new Error(res.error || "Failed to save the name")
            return res.data
        },
        onSuccess: () => {
            void qc.invalidateQueries({ queryKey: queryKeys.networkLANDevices() })
        },
    })
}

export function usePortForwards(enabled = true) {
    return useQuery({
        queryKey: queryKeys.networkPortForwards(),
        queryFn: async () => {
            const res = await getPortForwards()
            if (!res.success) throw new Error(res.error || "Failed to fetch port forwards")
            return res.data!
        },
        enabled,
        staleTime: 10 * 1000,
        retry: false,
    })
}

/** Forwards touch only the nft table, not addressing, so they apply at once —
 *  no dead-man countdown, unlike the LAN. */
export function useSavePortForward() {
    const qc = useQueryClient()
    return useMutation({
        mutationFn: async (pf: PortForwardInput) => {
            const res = pf.id ? await updatePortForward(pf.id, pf) : await createPortForward(pf)
            if (!res.success) throw new Error(res.error || "Failed to save the forward")
            return res.data
        },
        onSuccess: () => {
            void qc.invalidateQueries({ queryKey: queryKeys.networkPortForwards() })
        },
    })
}

export function useDeletePortForward() {
    const qc = useQueryClient()
    return useMutation({
        mutationFn: async (id: number) => {
            const res = await deletePortForward(id)
            if (!res.success) throw new Error(res.error || "Failed to delete the forward")
            return res.data
        },
        onSuccess: () => {
            void qc.invalidateQueries({ queryKey: queryKeys.networkPortForwards() })
        },
    })
}

export function useVPNProfiles(enabled = true) {
    return useQuery({
        queryKey: queryKeys.networkVPNProfiles(),
        queryFn: async () => {
            const res = await getVPNProfiles()
            if (!res.success) throw new Error(res.error || "Failed to read the VPN profiles")
            return res.data!
        },
        enabled,
        staleTime: 10 * 1000,
        retry: false,
    })
}

/** Polls while the tab is visible. The handshake age is the only liveness
 *  signal WireGuard gives, and it moves slowly. */
export function useVPNStatus(enabled = true) {
    return useQuery({
        queryKey: queryKeys.networkVPNStatus(),
        queryFn: async () => {
            const res = await getVPNStatus()
            if (!res.success) throw new Error(res.error || "Failed to read the VPN status")
            return res.data!
        },
        enabled,
        refetchInterval: enabled ? 5 * 1000 : false,
        refetchIntervalInBackground: false,
        staleTime: 2 * 1000,
        retry: false,
    })
}

export function useSaveVPNProfile() {
    const qc = useQueryClient()
    return useMutation({
        mutationFn: async ({ id, ...input }: VPNProfileInput & { id?: number }) => {
            const res = id ? await updateVPNProfile(id, input) : await createVPNProfile(input)
            if (!res.success) throw new Error(res.error || "Failed to save the VPN")
            return res.data!
        },
        onSuccess: () => {
            void qc.invalidateQueries({ queryKey: queryKeys.networkVPNProfiles() })
        },
    })
}

export function useDeleteVPNProfile() {
    const qc = useQueryClient()
    return useMutation({
        mutationFn: async (id: number) => {
            const res = await deleteVPNProfile(id)
            if (!res.success) throw new Error(res.error || "Failed to delete the VPN")
            return res.data
        },
        onSuccess: () => {
            void qc.invalidateQueries({ queryKey: queryKeys.networkVPNProfiles() })
        },
    })
}

/** The server's own parser, so the preview can't disagree with what's stored. */
export function useParseVPNInput() {
    return useMutation({
        mutationFn: async (raw: string) => {
            const res = await parseVPNInput(raw)
            if (!res.success) throw new Error(res.error || "This is not a WireGuard config")
            return { config: res.data!, verdicts: res.verdicts ?? [] }
        },
    })
}

export function useGenerateVPNKeypair() {
    return useMutation({
        mutationFn: async () => {
            const res = await generateVPNKeypair()
            if (!res.success) throw new Error(res.error || "Failed to generate a key")
            return res.data!
        },
    })
}

/** The free VPN. While it is on its way this asks often; once it is there, rarely. */
export function useNasNetVPN(enabled = true) {
    return useQuery({
        queryKey: queryKeys.networkNasNetVPN(),
        queryFn: async () => {
            const res = await getNasNetVPN()
            if (!res.success) throw new Error(res.error || "Failed to read NasNet VPN")
            return res.data!
        },
        enabled,
        refetchInterval: (query) => {
            const status = query.state.data?.status
            return status === "getting" || status === "failed" ? 3000 : 60_000
        },
        staleTime: 2000,
        retry: false,
    })
}

export function useClaimNasNetVPN() {
    const qc = useQueryClient()
    return useMutation({
        mutationFn: async () => {
            const res = await claimNasNetVPN()
            if (!res.success) throw new Error(res.error || "Failed to ask for NasNet VPN")
            return res.data!
        },
        onSuccess: (view) => {
            qc.setQueryData(queryKeys.networkNasNetVPN(), view)
            void qc.invalidateQueries({ queryKey: queryKeys.networkVPNProfiles() })
        },
    })
}

export function useStopNasNetVPN() {
    const qc = useQueryClient()
    return useMutation({
        mutationFn: async () => {
            const res = await stopNasNetVPN()
            if (!res.success) throw new Error(res.error || "Failed to stop")
            return res.data
        },
        onSuccess: () => {
            void qc.invalidateQueries({ queryKey: queryKeys.networkNasNetVPN() })
        },
    })
}

/** Instant: it only moves traffic between tunnels already enabled. */
export function useSetPoolStrategy() {
    const qc = useQueryClient()
    return useMutation({
        mutationFn: async (strategy: PoolStrategy) => {
            const res = await setVPNPoolStrategy(strategy)
            if (!res.success) throw new Error(res.error || "Failed to change how the pool is used")
            return res.data
        },
        onSuccess: () => {
            // there are roles only in an order
            void qc.invalidateQueries({ queryKey: queryKeys.networkVPNProfiles() })
            void qc.invalidateQueries({ queryKey: queryKeys.networkVPNStatus() })
            void qc.invalidateQueries({ queryKey: queryKeys.networkHealth() })
        },
    })
}

/** Trades places with whoever has the role. */
export function useSetVPNRole() {
    const qc = useQueryClient()
    return useMutation({
        mutationFn: async ({ id, role }: { id: number; role: VPNRole }) => {
            const res = await setVPNRole(id, role)
            if (!res.success) throw new Error(res.error || "Failed to change the role")
            return res.data
        },
        onSuccess: () => {
            void qc.invalidateQueries({ queryKey: queryKeys.networkVPNProfiles() })
            void qc.invalidateQueries({ queryKey: queryKeys.networkVPNStatus() })
            void qc.invalidateQueries({ queryKey: queryKeys.networkHealth() })
        },
    })
}

/** Only the total on the page starts again. */
export function useResetVPNTraffic() {
    const qc = useQueryClient()
    return useMutation({
        mutationFn: async (id: number) => {
            const res = await resetVPNTraffic(id)
            if (!res.success) throw new Error(res.error || "Failed to reset the traffic")
            return res.data
        },
        onSuccess: () => {
            void qc.invalidateQueries({ queryKey: queryKeys.networkOverview() })
        },
    })
}

/** Same blast radius as a role edit: one tunnel re-handshakes, nothing else. */
export function useSetVPNTransport() {
    const qc = useQueryClient()
    return useMutation({
        mutationFn: async ({ id, uplinkKey }: { id: number; uplinkKey: string }) => {
            const res = await setVPNProfileTransport(id, uplinkKey)
            if (!res.success) throw new Error(res.error || "Failed to change the tunnel's uplink")
            return res.data
        },
        onSuccess: () => {
            void qc.invalidateQueries({ queryKey: queryKeys.networkVPNProfiles() })
            void qc.invalidateQueries({ queryKey: queryKeys.networkVPNStatus() })
            void qc.invalidateQueries({ queryKey: queryKeys.networkHealth() })
        },
    })
}

export function useRadios(enabled = true) {
    return useQuery({
        queryKey: queryKeys.networkWifi(),
        queryFn: async () => {
            const res = await getRadios()
            if (!res.success) throw new Error(res.error || "Failed to read the radios")
            return res.data!
        },
        enabled,
        staleTime: 10 * 1000,
        // A card can be pulled out or put in while the page is open.
        refetchInterval: ({ state: { data } }) => (data?.some((r) => r.live.state === "starting" || !r.interface_id) ? 5 * 1000 : 10 * 1000),
        refetchIntervalInBackground: false,
        retry: false,
    })
}

/** The networks next to the home's own. */
export function useWifiNetworks() {
    return useQuery({
        queryKey: queryKeys.networkWifiNetworks(),
        queryFn: async () => {
            const res = await getWifiNetworks()
            if (!res.success) throw new Error(res.error || "Failed to read the Wi-Fi networks")
            return res.data!
        },
        staleTime: 10 * 1000,
        refetchInterval: ({ state: { data } }) => (data?.some((n) => n.live.state === "starting") ? 5 * 1000 : 10 * 1000),
        refetchIntervalInBackground: false,
        retry: false,
    })
}

export function useWifiClients() {
    return useQuery({
        queryKey: queryKeys.networkWifiClients(),
        queryFn: async () => {
            const res = await getWifiClients()
            if (!res.success) throw new Error(res.error || "Failed to read who is on Wi-Fi")
            return res.data!
        },
        refetchInterval: 5 * 1000,
        refetchIntervalInBackground: false,
        retry: false,
    })
}

/** For the join code. Every read is written to the activity log, so it is asked for once.
 *  A number is an added network, a text the key of a card. */
export function useWifiPassword(key: string | number | undefined, enabled = true) {
    return useQuery({
        queryKey: queryKeys.networkWifiPassword(String(key ?? "")),
        queryFn: async () => {
            const res = await (typeof key === "number" ? getWifiNetworkPassword(key) : getWifiPassword(key!))
            if (!res.success) throw new Error(res.error || "Failed to read the Wi-Fi password")
            return res.data!
        },
        enabled: enabled && !!key,
        staleTime: Infinity,
        gcTime: 0,
        retry: false,
    })
}

/** A scan changes nothing on the box, so nothing is invalidated. */
export function useScanWifi() {
    return useMutation({
        mutationFn: async (key: string) => {
            const res = await scanWifi(key)
            if (!res.success) throw new Error(res.error || "Failed to scan")
            return res.data!
        },
    })
}

/** The mapper reconciles every 30s; polling faster re-reads the same pass.
 *  Switched off, there is nothing to watch: one read settles it. */
export function usePortMapStatus(enabled = true) {
    return useQuery({
        queryKey: queryKeys.networkPortMapStatus(),
        queryFn: async () => {
            const res = await getPortMapStatus()
            if (!res.success) throw new Error(res.error || "Failed to read the mapping status")
            return res.data!
        },
        enabled,
        refetchInterval: (query) => (enabled && query.state.data?.enabled ? 15 * 1000 : false),
        refetchIntervalInBackground: false,
        staleTime: 5000,
        retry: false,
    })
}

export function usePortMapRules(enabled = true) {
    return useQuery({
        queryKey: queryKeys.networkPortMapRules(),
        queryFn: async () => {
            const res = await getPortMapRules()
            if (!res.success) throw new Error(res.error || "Failed to fetch the mapping rules")
            return res.data!
        },
        enabled,
        staleTime: 10 * 1000,
        retry: false,
    })
}

export function useSavePortMapRule() {
    const qc = useQueryClient()
    return useMutation({
        mutationFn: async (r: PortMapRuleInput) => {
            const res = r.id ? await updatePortMapRule(r.id, r) : await createPortMapRule(r)
            if (!res.success) throw new Error(res.error || "Failed to save the rule")
            return res.data
        },
        onSuccess: () => {
            void qc.invalidateQueries({ queryKey: queryKeys.networkPortMapRules() })
            void qc.invalidateQueries({ queryKey: queryKeys.networkPortMapStatus() })
        },
    })
}

export function useDeletePortMapRule() {
    const qc = useQueryClient()
    return useMutation({
        mutationFn: async (id: number) => {
            const res = await deletePortMapRule(id)
            if (!res.success) throw new Error(res.error || "Failed to delete the rule")
            return res.data
        },
        onSuccess: () => {
            void qc.invalidateQueries({ queryKey: queryKeys.networkPortMapRules() })
            void qc.invalidateQueries({ queryKey: queryKeys.networkPortMapStatus() })
        },
    })
}

export function useProbePortMap() {
    const qc = useQueryClient()
    return useMutation({
        mutationFn: async () => {
            const res = await probePortMap()
            if (!res.success) throw new Error(res.error || "Probe failed to start")
            return res.data
        },
        onSuccess: () => {
            void qc.invalidateQueries({ queryKey: queryKeys.networkPortMapStatus() })
        },
    })
}
