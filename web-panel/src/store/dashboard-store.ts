import { create } from "zustand"
import { persist } from "zustand/middleware"
import type { Layout, ResponsiveLayouts } from "react-grid-layout"

type Layouts = ResponsiveLayouts

export const WIDGET_IDS = {
    STATS_ROW: "stats-row",
    NETWORK_TRAFFIC: "network-traffic",
    SYSTEM_HEALTH: "system-health",
    ACTIVITY_FEED: "activity-feed",
    ACTIVITY_HEATMAP: "activity-heatmap",
    PEAK_HOURS: "peak-hours",
    BLOCKED_DOMAINS: "blocked-domains",
} as const

export type WidgetId = (typeof WIDGET_IDS)[keyof typeof WIDGET_IDS]

// Two columns on wide screens, so a widget is either half or full width and
// snaps between the two; narrower screens stack everything full width.
const DEFAULT_LAYOUTS: Layouts = {
    lg: [
        { i: WIDGET_IDS.STATS_ROW, x: 0, y: 0, w: 2, h: 3, minW: 2, minH: 3, isResizable: false },
        { i: WIDGET_IDS.NETWORK_TRAFFIC, x: 1, y: 3, w: 1, h: 12, minH: 8 },
        { i: WIDGET_IDS.SYSTEM_HEALTH, x: 0, y: 15, w: 1, h: 8, minH: 6 },
        { i: WIDGET_IDS.ACTIVITY_FEED, x: 1, y: 15, w: 1, h: 8, minH: 6 },
        { i: WIDGET_IDS.ACTIVITY_HEATMAP, x: 0, y: 23, w: 1, h: 6, minH: 5 },
        { i: WIDGET_IDS.PEAK_HOURS, x: 0, y: 29, w: 1, h: 10, minH: 8 },
        { i: WIDGET_IDS.BLOCKED_DOMAINS, x: 1, y: 29, w: 1, h: 10, minH: 8 },
    ],
    md: [
        { i: WIDGET_IDS.STATS_ROW, x: 0, y: 0, w: 1, h: 3, minH: 3, isResizable: false },
        { i: WIDGET_IDS.NETWORK_TRAFFIC, x: 0, y: 15, w: 1, h: 12, minH: 8 },
        { i: WIDGET_IDS.SYSTEM_HEALTH, x: 0, y: 27, w: 1, h: 8, minH: 6 },
        { i: WIDGET_IDS.ACTIVITY_FEED, x: 0, y: 35, w: 1, h: 8, minH: 6 },
        { i: WIDGET_IDS.ACTIVITY_HEATMAP, x: 0, y: 43, w: 1, h: 6, minH: 5 },
        { i: WIDGET_IDS.PEAK_HOURS, x: 0, y: 55, w: 1, h: 10, minH: 8 },
        { i: WIDGET_IDS.BLOCKED_DOMAINS, x: 0, y: 65, w: 1, h: 10, minH: 8 },
    ],
    sm: [
        { i: WIDGET_IDS.STATS_ROW, x: 0, y: 0, w: 1, h: 3, isResizable: false },
        { i: WIDGET_IDS.NETWORK_TRAFFIC, x: 0, y: 15, w: 1, h: 12 },
        { i: WIDGET_IDS.SYSTEM_HEALTH, x: 0, y: 27, w: 1, h: 8 },
        { i: WIDGET_IDS.ACTIVITY_FEED, x: 0, y: 35, w: 1, h: 8 },
        { i: WIDGET_IDS.ACTIVITY_HEATMAP, x: 0, y: 43, w: 1, h: 6 },
        { i: WIDGET_IDS.PEAK_HOURS, x: 0, y: 55, w: 1, h: 10 },
        { i: WIDGET_IDS.BLOCKED_DOMAINS, x: 0, y: 65, w: 1, h: 10 },
    ],
}

const defaultVisibility: Record<string, boolean> = Object.values(WIDGET_IDS).reduce(
    (acc, id) => ({ ...acc, [id]: true }),
    {} as Record<string, boolean>
)

interface DashboardStore {
    layouts: Layouts
    isEditMode: boolean
    widgetVisibility: Record<string, boolean>
    setLayouts: (layouts: Layouts) => void
    setEditMode: (editing: boolean) => void
    toggleWidget: (widgetId: string) => void
    resetLayouts: () => void
}

export const useDashboardStore = create<DashboardStore>()(
    persist(
        (set) => ({
            layouts: DEFAULT_LAYOUTS,
            isEditMode: false,
            widgetVisibility: defaultVisibility,
            setLayouts: (layouts) => set({ layouts }),
            setEditMode: (isEditMode) => set({ isEditMode }),
            toggleWidget: (widgetId) =>
                set((state) => ({
                    widgetVisibility: {
                        ...state.widgetVisibility,
                        [widgetId]: !state.widgetVisibility[widgetId],
                    },
                })),
            resetLayouts: () =>
                set({ layouts: DEFAULT_LAYOUTS, widgetVisibility: defaultVisibility }),
        }),
        {
            name: "dashboard-layout",
            // v2: the grid went from 12 columns to 2, so older saved layouts
            // no longer fit and start over from the default.
            version: 2,
            migrate: () => ({ layouts: DEFAULT_LAYOUTS, widgetVisibility: defaultVisibility }),
            partialize: (state) => ({
                layouts: state.layouts,
                widgetVisibility: state.widgetVisibility,
            }),
        }
    )
)
