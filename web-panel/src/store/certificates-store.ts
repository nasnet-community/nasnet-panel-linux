import { create } from "zustand"
import { persist } from "zustand/middleware"

export type LedgerFilter = "valid" | "expiring" | "revoked" | "orphan" | "legacy"

interface CertificatesState {
    /** Ticked statuses; none ticked shows every certificate. */
    filters: LedgerFilter[]
    search: string
    selected: Set<number>
    toggleFilter: (filter: LedgerFilter) => void
    clearFilters: () => void
    setSearch: (search: string) => void
    toggleSelected: (id: number) => void
    setSelected: (ids: number[]) => void
    clearSelected: () => void
}

export const useCertificatesStore = create<CertificatesState>()(
    persist(
        (set) => ({
            filters: [],
            search: "",
            selected: new Set<number>(),
            toggleFilter: (f) => set((s) => ({ filters: s.filters.includes(f) ? s.filters.filter(x => x !== f) : [...s.filters, f], selected: new Set() })),
            clearFilters: () => set({ filters: [], selected: new Set() }),
            setSearch: (search) => set({ search }),
            toggleSelected: (id) => set((s) => {
                const next = new Set(s.selected)
                if (next.has(id)) next.delete(id)
                else next.add(id)
                return { selected: next }
            }),
            setSelected: (ids) => set({ selected: new Set(ids) }),
            clearSelected: () => set({ selected: new Set() }),
        }),
        {
            name: "certificates-page",
            version: 1,
            // Version 0 kept a single filter; start the new multi-select empty.
            migrate: () => ({ filters: [] }),
            partialize: (s) => ({ filters: s.filters }),
        },
    ),
)
