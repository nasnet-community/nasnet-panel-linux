import { useSyncExternalStore } from "react"

function subscribe(changed: () => void) {
    const seen = new MutationObserver(changed)
    seen.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] })
    return () => seen.disconnect()
}

/** Reads the class the theme switch sets, so it also works outside the theme provider. */
export function useDark(): boolean {
    return useSyncExternalStore(subscribe, () => document.documentElement.classList.contains("dark"), () => false)
}
