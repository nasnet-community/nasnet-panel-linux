import { api } from "@/lib/api"
import type { DomesticAddress, DomesticList } from "@/lib/types/network"

const AT = "/api/v1/network/domestic-list"

export const getDomesticList = () => api.get<DomesticList>(AT)
// The router asks two places, each more than once, and gives up after 140 seconds.
export const updateDomesticList = () => api.post<null>(`${AT}/update`, {}, 150_000)

export type DomesticAddressInput = Omit<DomesticAddress, "id"> & { id?: number }
export const saveDomesticAddress = ({ id, ...a }: DomesticAddressInput) =>
    id ? api.put<null>(`${AT}/own/${id}`, a) : api.post<null>(`${AT}/own`, a)
export const deleteDomesticAddress = (id: number) => api.delete<null>(`${AT}/own/${id}`)
