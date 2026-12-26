import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import type { ApiResponse } from "@/lib/api"
import * as list from "@/lib/api/domestic-list"
import { queryKeys } from "@/lib/queries/keys"

const answer = async <T,>(res: Promise<ApiResponse<T>>) => {
    const { success, data, error } = await res
    if (!success) throw new Error(error || "No answer")
    return data as T
}

export function useDomesticList() {
    return useQuery({ queryKey: queryKeys.networkDomesticList(), queryFn: () => answer(list.getDomesticList()), staleTime: 10_000, retry: false })
}

function useListChange<In>(run: (input: In) => Promise<ApiResponse<unknown>>) {
    const qc = useQueryClient()
    return useMutation({
        mutationFn: (input: In) => answer(run(input)),
        onSettled: () => qc.invalidateQueries({ queryKey: queryKeys.networkDomesticList() }),
    })
}

export const useUpdateDomesticList = () => useListChange<void>(list.updateDomesticList)
export const useSaveDomesticAddress = () => useListChange(list.saveDomesticAddress)
export const useDeleteDomesticAddress = () => useListChange(list.deleteDomesticAddress)
