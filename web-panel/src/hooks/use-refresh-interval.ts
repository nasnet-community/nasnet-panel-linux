import { useSettingsStore } from "@/store/settings-store"

// Auto-refresh cadence from the saved setting (default 10 s), in ms.
// false = off, which is what react-query wants for "don't poll".
export function useRefreshInterval(): number | false {
    const seconds = useSettingsStore((s) => s.refreshInterval)
    return seconds > 0 ? seconds * 1000 : false
}
