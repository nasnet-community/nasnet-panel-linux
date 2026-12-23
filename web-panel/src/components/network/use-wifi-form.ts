import { useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { wifiChange } from "@/components/network/wifi-changes"
import type { Change } from "@/components/router/use-armed-change"
import { queryKeys } from "@/lib/queries/keys"
import { wifiDraft, wifiErrors, type WifiDraft } from "@/lib/wifi"
import type { NetworkInterfaceView, RadioView } from "@/lib/types/network"

/** What somebody typed about one Wi-Fi card. Untouched, it follows the router. */
export function useWifiForm(radio: RadioView, interfaces: NetworkInterfaceView[]) {
    const qc = useQueryClient()
    const stored = wifiDraft(radio)
    const [edited, setEdited] = useState<WifiDraft | null>(null)
    const [errors, setErrors] = useState<Record<string, string>>({})
    const draft = edited ?? stored
    const dirty = !!edited && (edited.psk !== null || JSON.stringify(edited) !== JSON.stringify(stored))

    const patch = (next: Partial<WifiDraft>) => {
        setEdited({ ...draft, ...next })
        setErrors({})
    }

    /** The change to ask about, or null when something is wrong with the form. */
    const change = (): Change | null => {
        const wrong = wifiErrors(draft, radio.mode === "ap" && !!radio.config?.ssid)
        setErrors(wrong)
        if (Object.keys(wrong).length > 0) return null
        return wifiChange(radio, interfaces, draft, async () => {
            setEdited(null)
            // the join code is drawn from the stored one
            await qc.invalidateQueries({ queryKey: queryKeys.networkWifiPassword(radio.key) })
        })
    }

    return { draft, dirty, errors, patch, change }
}
