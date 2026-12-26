import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import type { ApiResponse } from "@/lib/api"
import * as dns from "@/lib/api/dns"
import { queryKeys } from "@/lib/queries/keys"
import type { DNSGroup } from "@/lib/types/home-dns"

const answer = async <T,>(res: Promise<ApiResponse<T>>) => {
    const { success, data, error } = await res
    if (!success) throw new Error(error || "No answer")
    return data as T
}

export function useDNS() {
    return useQuery({ queryKey: queryKeys.networkDNS(), queryFn: () => answer(dns.getDNS()), staleTime: 10_000, retry: false })
}

/** Each look asks the servers, so only an open page does it. */
export function useDNSStatus(enabled: boolean) {
    return useQuery({ queryKey: queryKeys.networkDNSStatus(), queryFn: () => answer(dns.getDNSStatus()), enabled, refetchInterval: 10_000, retry: false })
}

function useDNSChange<In>(run: (input: In) => Promise<ApiResponse<unknown>>) {
    const qc = useQueryClient()
    return useMutation({
        mutationFn: (input: In) => answer(run(input)),
        // A failed ad list download is shown on the page too.
        onSettled: () => void qc.invalidateQueries({ queryKey: queryKeys.networkDNS() }),
    })
}

export const useSaveDNSRecord = () => useDNSChange(dns.saveDNSRecord)
export const useDeleteDNSRecord = () => useDNSChange(dns.deleteDNSRecord)
export const useSetAdBlock = () => useDNSChange(dns.setAdBlock)
export const useRefreshAdList = () => useDNSChange<void>(dns.refreshAdList)
export const useClearDNSCache = () => useDNSChange<void>(dns.clearDNSCache)

export function useTestDNS() {
    return useMutation({ mutationFn: (name: string) => answer(dns.testDNS(name)) })
}

export function useTryDNSServer(group: DNSGroup) {
    return useMutation({ mutationFn: (server: string) => answer(dns.tryDNSServer(group, server)) })
}
