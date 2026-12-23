import { useCallback, useState } from "react"
import { ApiError } from "@/lib/api"
import { openServerPort } from "@/lib/api/setup"
import { commandIn } from "@/lib/panel-says"
import type { OpenPortRequest } from "@/lib/types/setup"

/** What still has to be said about a port the panel didn't open. */
export interface PortNote {
    /** unknown: this panel can't open ports, so nobody tried. */
    state: "closed" | "unknown"
    port: number
    protos: string[]
    why?: string
    /** Its firewall can't be read, so this has to be run by hand. */
    command?: string
}

const OPEN = ["opened", "already_open", "no_firewall"]

/** An unknown address answers 404, or with the panel's own page. */
export const olderPanel = (error: unknown) =>
    error instanceof ApiError && (error.status === 404 || (error.code === "INVALID_RESPONSE" && error.status === 200))

/** null when people can get in. Never throws, the connection is there either way. */
export async function openPort(target: OpenPortRequest, port: number, protos: string[]): Promise<PortNote | null> {
    try {
        const { data, error } = await openServerPort(target)
        if (data && OPEN.includes(data.state)) return null
        return { state: "closed", port, protos: data?.protos?.length ? data.protos : protos, why: data?.detail || error, command: commandIn(data?.detail) }
    } catch (error) {
        return { state: olderPanel(error) ? "unknown" : "closed", port, protos, why: error instanceof Error ? error.message : undefined }
    }
}

const STORAGE_KEY = "nasnet-panel.server.closed-ports"
type Notes = Record<string, PortNote | undefined>

const keyOf = (target: OpenPortRequest) => ("inbound_id" in target ? `c${target.inbound_id}` : `t${target.tunnel_id}`)

function read(): Notes {
    try {
        const notes: Notes = {}
        for (const [key, value] of Object.entries(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") as Record<string, Partial<PortNote> | null>)) {
            if (typeof value?.port === "number" && Array.isArray(value.protos)) notes[key] = { state: "closed", port: value.port, protos: value.protos.map(String), command: typeof value.command === "string" ? value.command : undefined }
        }
        return notes
    } catch {
        return {}
    }
}

function store(key: string, note: PortNote | null) {
    try {
        const notes = read()
        if (note?.state === "closed") notes[key] = { state: "closed", port: note.port, protos: note.protos, command: note.command }
        else delete notes[key]
        localStorage.setItem(STORAGE_KEY, JSON.stringify(notes))
    } catch {
        // A private window may refuse; the note then lives until a reload.
    }
}

export type KeepNote = (target: OpenPortRequest, note: PortNote | null) => void

/** Which ports stayed closed. The server can't be asked, so it's kept here, also over a reload. */
export function usePortNotes() {
    const [notes, setNotes] = useState(read)
    const keep = useCallback<KeepNote>((target, note) => {
        store(keyOf(target), note)
        setNotes((old) => ({ ...old, [keyOf(target)]: note ?? undefined }))
    }, [])
    /** A note about a port the connection had before is of no use. */
    const noteFor = (target: OpenPortRequest, port: number) => {
        const note = notes[keyOf(target)]
        return note?.port === port ? note : undefined
    }
    return { noteFor, keep }
}
