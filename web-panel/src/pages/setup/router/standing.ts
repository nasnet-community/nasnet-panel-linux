import { useMemo } from "react"
import { useCurrentSetup, useNetworkOverview } from "@/lib/queries"
import type { WifiLive } from "@/lib/types/network"
import { NO_SECRETS, fromRequest, type Answers, type LineId, type Secrets } from "./answers"
import { buildModel, stayingParts, type Known, type Model, type Part } from "./model"

/** The setup this router runs already, while a second one is made. */
export interface Standing {
    answers: Answers
    model: Model
    /** What the new answers leave as it is. */
    stays: Record<Part, boolean>
    /** How its VPN does right now, null while nobody knows. */
    vpn: "working" | "connecting" | "down" | null
    wifiDevices?: number
    /** What the home Wi-Fi really does, when that is known. */
    wifiIs?: WifiLive["state"]
}

const VPN_NOW = { working: "working", waiting: "connecting", blocked: "down", down: "down", not_set: null } as const

interface Asked {
    answers: Answers
    secrets: Secrets
    model: Model
    known: Known
    names: Record<LineId, string>
    /** Back from a try: the settings are the old ones again, so they are read anew. */
    undone: boolean
    /** It says nothing while a setup is applied. */
    quiet: boolean
}

export function useStanding({ answers, secrets, model, known, names, undone, quiet }: Asked): Standing | null {
    const { data: setup } = useCurrentSetup(answers.again && undone)
    const { data: overview } = useNetworkOverview(answers.again && !quiet)
    const old = useMemo(() => {
        if (!answers.again || !setup?.setup) return null
        const was = fromRequest(setup, true)
        return { answers: was, model: buildModel(was, NO_SECRETS, known, names) }
    }, [answers.again, setup, known, names])
    const stays = useMemo(() => old && stayingParts({ answers, secrets, model }, { ...old, secrets: NO_SECRETS }), [old, answers, secrets, model])
    if (!old || !stays) return null
    const path = overview?.paths.find((p) => p.id === "foreign")
    return { ...old, stays, vpn: path ? VPN_NOW[path.state] : null, wifiDevices: overview?.home.wifi, wifiIs: overview?.home.wifi_live.state }
}
