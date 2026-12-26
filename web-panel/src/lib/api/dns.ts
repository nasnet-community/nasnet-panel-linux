import { api, type ApiResponse } from "@/lib/api"
import type { DNSGroup, DNSRecord, DNSReply, DNSServersRequest, DNSStatus, DNSTest, DNSView } from "@/lib/types/home-dns"
import type { NetworkApply, Verdict } from "@/lib/types/network"

const AT = "/api/v1/network/dns"
// New servers are asked first, and then the home's DNS starts again.
const SLOW_MS = 90_000

export const getDNS = () => api.get<DNSView>(AT)
export const getDNSStatus = () => api.get<DNSStatus>(`${AT}/status`)
export const setDNSServers = (req: DNSServersRequest): Promise<ApiResponse<NetworkApply> & { verdicts?: Verdict[] }> =>
    api.put<NetworkApply>(`${AT}/servers`, req, SLOW_MS)
export const tryDNSServer = (group: DNSGroup, server: string) => api.post<DNSReply[]>(`${AT}/servers/try`, { group, server })
export const testDNS = (name: string) => api.post<DNSTest>(`${AT}/test`, { name })
export const clearDNSCache = () => api.delete<null>(`${AT}/cache`)
export const setAdBlock = (enabled: boolean) => api.put<null>(`${AT}/ad-block`, { enabled }, SLOW_MS)
export const refreshAdList = () => api.post<null>(`${AT}/ad-block/refresh`, {}, SLOW_MS)

export type DNSRecordInput = Omit<DNSRecord, "id"> & { id?: number }
export const saveDNSRecord = ({ id, ...rec }: DNSRecordInput) =>
    id ? api.put<null>(`${AT}/records/${id}`, rec) : api.post<null>(`${AT}/records`, rec)
export const deleteDNSRecord = (id: number) => api.delete<null>(`${AT}/records/${id}`)
