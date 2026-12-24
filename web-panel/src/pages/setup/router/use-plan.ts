import { useEffect, useMemo, useRef, useState } from "react"
import i18n from "@/i18n"
import { isFarsi } from "@/i18n/format"
import { rtl } from "@/lib/net-format"
import { panelSays } from "@/lib/panel-says"
import type { Verdict } from "@/lib/types/network"
import type { SetupPlan, SetupRequest } from "@/lib/types/setup"
import type { LineId } from "./answers"

export interface PlanState {
    checking: boolean
    plan: SetupPlan | null
    /** The check itself failed. That doesn't forbid anything. */
    failed: boolean
    again: () => void
}

/** What the router says about these answers, asked again whenever they change. */
export function usePlan(request: SetupRequest | null, ask: (req: SetupRequest) => Promise<SetupPlan>): PlanState {
    const key = useMemo(() => (request ? JSON.stringify({ ...request, request_id: "", confirmed: false }) : ""), [request])
    const [answer, setAnswer] = useState<{ key: string; plan: SetupPlan | null }>({ key: "", plan: null })
    const [round, setRound] = useState(0)
    const latest = useRef(request)
    useEffect(() => { latest.current = request })

    useEffect(() => {
        if (!key || !latest.current) return
        let stale = false
        ask(latest.current).then(
            (plan) => !stale && setAnswer({ key, plan }),
            () => !stale && setAnswer({ key, plan: null }),
        )
        return () => { stale = true }
    }, [key, round, ask])

    const current = answer.key === key && key !== ""
    return {
        checking: key !== "" && !current,
        plan: current ? answer.plan : null,
        failed: current && !answer.plan,
        again: () => {
            setAnswer({ key: "", plan: null })
            setRound((n) => n + 1)
        },
    }
}

/** The router's sentence without the part about typing CONFIRM: here it's a box to tick. */
export function verdictText(v: Verdict): string {
    const said = v.message.replace(/\s*Type CONFIRM[^.]*\.?/i, "").trim()
    const text = panelSays(said)
    return isFarsi() && text === said ? rtl(i18n.t(`router:change.rule.${v.rule}_${v.level}`, { defaultValue: "" })) || said : text
}

export type ReviewRow = LineId | "lines" | "vpn" | "vpnServer" | "wifi" | "homePorts" | "homeAddress" | "general"

export function rowOf(v: Verdict): ReviewRow {
    const field = v.field ?? ""
    const line = /^(domestic|starlink)\./.exec(field)?.[1]
    if (line) return line as LineId
    if (field === "domestic" || field === "starlink") return "lines"
    if (field.startsWith("vpn_server")) return "vpnServer"
    if (field.startsWith("vpn")) return "vpn"
    if (field.startsWith("wifi")) return "wifi"
    if (field === "home.interface_ids") return "homePorts"
    return field.startsWith("home") ? "homeAddress" : "general"
}
