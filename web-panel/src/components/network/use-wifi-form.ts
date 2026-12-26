import { useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { wifiChange } from "@/components/network/wifi-changes"
import type { Change } from "@/components/router/use-armed-change"
import { queryKeys } from "@/lib/queries/keys"
import { useWifiNetworks } from "@/lib/queries/use-network"
import { wifiDraft, wifiErrors, type WifiDraft } from "@/lib/wifi"
import type { NetworkInterfaceView, RadioView } from "@/lib/types/network"

interface Options {
    interfaces: NetworkInterfaceView[]
    /** The card with the other band, when that has a name of its own. */
    twin?: RadioView
    /** Only this card, whatever the other one does. */
    alone?: boolean
}

/** What somebody typed about one Wi-Fi card. Untouched, it follows the router. */
export function useWifiForm(radio: RadioView, { interfaces, twin, alone }: Options) {
    const qc = useQueryClient()
    const added = useWifiNetworks()
    const draftOf = wifiDraft(radio, alone ? undefined : twin)
    const stored = alone ? { ...draftOf, both: false } : draftOf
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
        const have = [radio, twin].flatMap((r) => (r?.mode === "ap" && r.config?.ssid ? [r.config.ssid] : []))
        const taken = (added.data ?? []).map((n) => n.ssid)
        const wrong = wifiErrors(draft, radio.mode === "ap" && !!radio.config?.ssid, have, taken)
        setErrors(wrong)
        if (Object.keys(wrong).length > 0) return null
        return wifiChange(radio, interfaces, stored, draft, async () => {
            setEdited(null)
            // the join codes are drawn from the stored ones
            await Promise.all([radio, twin].map((r) => r && qc.invalidateQueries({ queryKey: queryKeys.networkWifiPassword(r.key) })))
        })
    }

    return { draft, dirty, errors, patch, change, added: added.data ?? [] }
}
