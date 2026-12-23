import { useCallback, useState } from "react"
import type { ConnectionType, ServerSetupRequest } from "@/lib/types/setup"

export interface Answers {
    /** null until somebody picks, so a saved domain can come first. */
    kind: "ip" | "domain" | null
    /** "" means the address the server found itself. */
    ip: string
    domain: string
    /** Next was pressed on this address. */
    addressDone: boolean
    name: string
    limitGb: number
    days: number
    type: ConnectionType
    /** 0 means "pick for me". */
    port: number
    /** The run these answers went into, and what it was asked to do. */
    run: string
    runPort: number
    runOpens: boolean
}

export const NO_ANSWERS: Answers = {
    kind: null, ip: "", domain: "", addressDone: false, name: "", limitGb: 0, days: 0, type: "vless_reality", port: 0,
    run: "", runPort: 0, runOpens: true,
}

const STORAGE_KEY = "nasnet-panel.setup.server"
const TYPES: ConnectionType[] = ["vless_reality", "wireguard", "shadowsocks", "hysteria2"]
export const GB = 1024 ** 3
export const MAX_DAYS = 36500
export const MAX_NAME = 100

function read(): Answers {
    try {
        const v = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") as Record<keyof Answers, unknown>
        const text = (key: keyof Answers) => (typeof v[key] === "string" ? v[key] : "")
        const count = (key: keyof Answers) => (typeof v[key] === "number" && v[key] > 0 ? v[key] : 0)
        return {
            kind: v.kind === "ip" || v.kind === "domain" ? v.kind : null,
            ip: text("ip"),
            domain: text("domain"),
            addressDone: v.addressDone === true,
            name: text("name"),
            limitGb: count("limitGb"),
            days: count("days"),
            type: TYPES.find((type) => type === v.type) ?? "vless_reality",
            port: count("port"),
            run: text("run"),
            runPort: count("runPort"),
            runOpens: v.runOpens !== false,
        }
    } catch {
        return NO_ANSWERS
    }
}

function store(answers: Answers | null) {
    try {
        if (answers) localStorage.setItem(STORAGE_KEY, JSON.stringify(answers))
        else localStorage.removeItem(STORAGE_KEY)
    } catch {
        // A private window may refuse; the answers then live until a reload.
    }
}

/** What was typed so far. It survives a reload; the finished code is never kept here. */
export function useAnswers() {
    const [answers, setAnswers] = useState(read)
    const update = useCallback((change: Partial<Answers>) => {
        setAnswers((old) => {
            const next = { ...old, ...change }
            store(next)
            return next
        })
    }, [])
    const clear = useCallback(() => store(null), [])
    return { answers, update, clear }
}

export function toRequest(a: Answers): ServerSetupRequest {
    return {
        address: a.kind === "domain" ? { kind: "domain", value: a.domain } : { kind: "ip", value: a.ip },
        person: { name: a.name.trim(), data_limit_bytes: Math.round(a.limitGb * GB), days: a.days },
        connection: { type: a.type, port: a.port },
    }
}
