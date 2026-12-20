import { create } from "zustand"
import { persist } from "zustand/middleware"

// Alerts have no read state on the server, so this browser remembers which
// fired events the admin has already looked at.
const KEEP = 500

interface AlertsReadStore {
    readIds: number[]
    markRead: (ids: number[]) => void
}

export const useAlertsReadStore = create<AlertsReadStore>()(
    persist(
        (set) => ({
            readIds: [],
            markRead: (ids) =>
                set((state) => {
                    const next = new Set(state.readIds)
                    for (const id of ids) next.add(id)
                    // Newest ids are the highest; the oldest fall off first.
                    return { readIds: [...next].sort((a, b) => b - a).slice(0, KEEP) }
                }),
        }),
        { name: "alerts-read" },
    ),
)
