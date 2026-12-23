import type { RefObject } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useTranslation } from "react-i18next"
import type { TFunction } from "i18next"
import { ApiError, type ApiResponse } from "@/lib/api"
import { createCoreInbound, createCoreUser, toggleNodeProtocol, updateCoreInbound } from "@/lib/api/cores"
import { getInbound, toggleInboundDisabled } from "@/lib/api/inbounds"
import { addNodeInbound, deleteNodeInbound, restartXrayProcess, startXrayProcess, updateNodeInbound } from "@/lib/api/nodes"
import { isRealityDestError } from "@/lib/api/reality-dest"
import { settingsApi } from "@/lib/api/settings"
import { bulkManageInbounds, listSubscriptions } from "@/lib/api/subscriptions"
import { panelSays } from "@/lib/panel-says"
import { presetFor } from "@/lib/presets/core-presets"
import { queryKeys } from "@/lib/queries/keys"
import { toast } from "@/lib/toast"
import type { Inbound } from "@/lib/types"
import type { CoreInbound } from "@/lib/types/cores"
import type { OpenPortRequest } from "@/lib/types/setup"
import { certificate, NoCertificate, useWhyNot } from "./certificate"
import { buildConnection, portText, protosOf, type Template } from "./connections"
import { openPort, type KeepNote, type PortNote } from "./ports"

// The hooks these pages share say "inbound" in their toasts, so this page has its own.

function must<T>(res: ApiResponse<T>): T {
    if (!res.success) throw new Error(res.error || "The server gave no reason")
    return res.data as T
}

const said = (error: unknown) => (error instanceof Error ? error.message : "")
const why = (error: unknown) => said(error) ? panelSays(said(error)) : undefined

/** Xray couldn't start with the change. Most often another program has the new port. */
const notStarted = (error: unknown) => /port may be in use/.test(said(error))

/** The port is what has to change. */
export const portRefused = (error: unknown) => notStarted(error) || /already used by another program|has to stay free/.test(said(error))

/** It is off by now, the other changes aren't saved. */
class OnlyOff extends Error {}

/** The server names no reasons, it only words them for experts. */
export function reason(error: unknown, t: TFunction<"server">, port: number): string | undefined {
    const text = said(error)
    if (error instanceof OnlyOff) return t("reason.onlyOff")
    if (notStarted(error)) return t("reason.portTaken", { port })
    if (/already used by a tunnel/.test(text)) return t("reason.portTunnel", { port })
    if (/reverse (proxy|tunnel)/.test(text)) return t("reason.stillUsed")
    if (/^inbound reverted|connect to agent/.test(text)) return t("reason.notTaken")
    if (error instanceof ApiError && error.status === 404) return t("reason.gone")
    return why(error)
}

export function useSaveAddress() {
    const { t } = useTranslation("server")
    const qc = useQueryClient()
    return useMutation({
        mutationFn: (address: string) => settingsApi.save({ public_address: address }),
        onSuccess: () => {
            toast.success(t("toast.address"), { description: t("toast.addressSub") })
            void qc.invalidateQueries({ queryKey: queryKeys.settings })
            void qc.invalidateQueries({ queryKey: queryKeys.serverAddress() })
            void qc.invalidateQueries({ queryKey: queryKeys.cores })
        },
        onError: (error) => toast.error(t("toast.addressFailed"), { description: why(error) }),
    })
}

export function useRestart(nodeId: number) {
    const { t } = useTranslation("server")
    const qc = useQueryClient()
    return useMutation({
        mutationFn: async (stopped: boolean) => must(await (stopped ? startXrayProcess(nodeId) : restartXrayProcess(nodeId))),
        onSuccess: (_, stopped) => toast.success(t(stopped ? "toast.started" : "toast.restarted")),
        onError: (error, stopped) => toast.error(t(stopped ? "toast.startFailed" : "toast.restartFailed"), { description: why(error) }),
        onSettled: () => {
            void qc.invalidateQueries({ queryKey: queryKeys.nodes })
            void qc.invalidateQueries({ queryKey: queryKeys.serverOverview() })
        },
    })
}

export function useSwitchConnection(nodeId: number) {
    const { t } = useTranslation("server")
    const qc = useQueryClient()
    return useMutation({
        mutationFn: async ({ inbound }: { inbound: Inbound; name: string }) => must(await toggleInboundDisabled(inbound.id)),
        onSuccess: (_, { inbound, name }) => toast.success(t(inbound.is_disabled ? "toast.on" : "toast.off", { name })),
        onError: (error, { inbound, name }) => toast.error(t(inbound.is_disabled ? "toast.onFailed" : "toast.offFailed", { name }), { description: reason(error, t, inbound.port) }),
        onSettled: () => qc.invalidateQueries({ queryKey: queryKeys.nodeInbounds(nodeId) }),
    })
}

interface Change {
    inbound: Inbound
    change: Partial<Inbound>
}

/** Saves a connection and lets people through to its new port. The server closes the old one by itself. */
function useSaved(nodeId: number, keep: KeepNote, send: (change: Change) => Promise<void>) {
    const { t } = useTranslation("server")
    const qc = useQueryClient()
    return useMutation({
        mutationFn: async ({ inbound, change }: Change) => {
            await send({ inbound, change })
            const next = { ...inbound, ...change }
            return next.port === inbound.port ? undefined : openPort({ inbound_id: inbound.id }, next.port, protosOf(next))
        },
        onSuccess: (note, { inbound }) => {
            if (note !== undefined) keep({ inbound_id: inbound.id }, note)
            if (note?.state === "closed") toast.warning(t("toast.saved"), { description: portText(note, t) })
            else toast.success(t("toast.saved"))
        },
        // The dialog shows a refused cover site itself.
        onError: (error, { inbound, change }) => {
            if (!isRealityDestError(error)) toast.error(t("toast.saveFailed"), { description: reason(error, t, change.port ?? inbound.port) })
        },
        onSettled: () => qc.invalidateQueries({ queryKey: queryKeys.nodeInbounds(nodeId) }),
    })
}

/** Everything the expert form sends. */
export const useSaveConnection = (nodeId: number, keep: KeepNote) =>
    useSaved(nodeId, keep, async ({ inbound, change }) => { must(await updateNodeInbound(nodeId, inbound.id, change)) })

/** Only what was changed, on top of what the server has now: it takes a missing setting as a removed one. */
export const useChangeConnection = (nodeId: number, keep: KeepNote) =>
    useSaved(nodeId, keep, async ({ inbound: { id }, change }) => {
        const now = must(await getInbound(id))
        // Turning off has its own checks on the server.
        const turnedOff = change.is_disabled && !now.is_disabled
        if (turnedOff) must(await toggleInboundDisabled(id))
        if (Object.keys(change).some((key) => key !== "is_disabled") || change.is_disabled === false) {
            try {
                must(await updateNodeInbound(nodeId, id, { ...now, ...change }))
            } catch (error) {
                throw turnedOff ? new OnlyOff(said(error)) : error
            }
        }
    })

export function useDeleteConnection(nodeId: number, keep: KeepNote) {
    const { t } = useTranslation("server")
    const qc = useQueryClient()
    return useMutation({
        mutationFn: async ({ inbound }: { inbound: Inbound; name: string }) => {
            const { success, error } = await deleteNodeInbound(nodeId, inbound.id)
            if (!success) throw new Error(error)
        },
        onSuccess: (_, { inbound, name }) => {
            keep({ inbound_id: inbound.id }, null)
            toast.success(t("toast.deleted", { name }))
            for (const queryKey of [queryKeys.accounts, queryKeys.subscriptions, queryKeys.sni, queryKeys.serverOverview()]) void qc.invalidateQueries({ queryKey })
            return qc.invalidateQueries({ queryKey: queryKeys.nodeInbounds(nodeId) })
        },
        onError: (error, { inbound, name }) => toast.error(t("toast.deleteFailed", { name }), { description: reason(error, t, inbound.port) }),
    })
}

const PAGE = 100

/** Everybody whose access works now. */
async function activePeople(): Promise<number[]> {
    const ids: number[] = []
    for (let page = 1; ; page++) {
        const people = must(await listSubscriptions({ status: "active", page, per_page: PAGE })) ?? []
        ids.push(...people.map((p) => p.id))
        if (people.length < PAGE) return ids
    }
}

interface Given {
    given: number
    missed?: number
    failed?: boolean
}

const NOBODY: Given = { given: 0 }

/** The connection is there by now, so a failure here isn't a failure to add it. */
async function giveToEveryone(inboundId: number): Promise<Given> {
    try {
        const ids = await activePeople()
        if (!ids.length) return NOBODY
        const done = must(await bulkManageInbounds({ subscription_ids: ids, add_inbound_ids: [inboundId], remove_inbound_ids: [] }))
        return { given: done.accounts_added, missed: ids.length - done.accounts_added }
    } catch {
        return { ...NOBODY, failed: true }
    }
}

/** Tries a port once more that stayed closed. */
export function useOpenPort(keep: KeepNote, onOpened: () => void) {
    const { t } = useTranslation("server")
    return useMutation({
        mutationFn: ({ target, note }: { target: OpenPortRequest; note: PortNote }) => openPort(target, note.port, note.protos),
        onSuccess: (left, { target, note }) => {
            if (left) toast.error(t("toast.portFailed", { port: note.port }), { description: left.command ? portText(left, t) : left.why && panelSays(left.why) })
            else {
                toast.success(t("toast.port", { port: note.port }))
                onOpened()
            }
            keep(target, left)
        },
    })
}

export interface AddRequest {
    template: Template
    port: number
    domain: string
    everyone: boolean
    /** Another certificate or the setup has to end first. */
    onBusy: () => void
}

/** Finds the ones under way, also after the page was left. */
export const ADDING = ["server", "add-connection"]

/** Makes the certificate, then the connection, then opens its port and gives it to everyone. */
export function useAddConnection(nodeId: number, keep: KeepNote, gone: RefObject<boolean>) {
    const { t } = useTranslation("server")
    const whyNot = useWhyNot()
    const qc = useQueryClient()
    return useMutation({
        mutationKey: ADDING,
        mutationFn: async ({ template, port, domain, everyone, onBusy }: AddRequest) => {
            const cert = template.needsDomain ? await certificate(domain, onBusy) : undefined
            const added = must(await addNodeInbound(nodeId, buildConnection(template, port, domain, cert)))
            const target = { inbound_id: added.id }
            const [note, people] = await Promise.all([openPort(target, port, template.protos), everyone ? giveToEveryone(added.id) : NOBODY])
            return { target, note, people }
        },
        onSuccess: ({ target, note, people: { given, missed, failed } }, { template }) => {
            keep(target, note)
            const title = t("toast.added", { name: template.remark })
            const problems: string[] = []
            if (failed) problems.push(t("toast.notGiven"))
            else if (missed) problems.push(t("toast.missed", { count: missed }))
            if (note?.state === "closed") problems.push(portText(note, t))
            if (problems.length) toast.warning(title, { description: problems.join(" ") })
            else toast.success(title, given ? { description: t("toast.given", { count: given }) } : undefined)
        },
        // The dialog says it itself while it's open.
        onError: (error, { template, domain }) => {
            if (!gone.current) return
            const description = error instanceof NoCertificate ? whyNot(error, domain).join(" ") : why(error)
            toast.error(t("toast.addFailed", { name: template.remark }), { description })
        },
        onSettled: () => {
            void qc.invalidateQueries({ queryKey: queryKeys.nodeInbounds(nodeId) })
            void qc.invalidateQueries({ queryKey: queryKeys.sni })
            void qc.invalidateQueries({ queryKey: queryKeys.accounts })
            void qc.invalidateQueries({ queryKey: queryKeys.subscriptions })
        },
    })
}

// ── Telegram proxy ───────────────────────────────────────────────────────

/** One link for everybody, and each of their phones counts as a device. */
const SHARED_DEVICES = 1000

const addSharedUser = async (inboundId: number) =>
    must(await createCoreUser(inboundId, { email: "telegram-proxy", k_limit: SHARED_DEVICES }))

function useProxyDone() {
    const { t } = useTranslation("server")
    const qc = useQueryClient()
    return {
        refresh: () => void qc.invalidateQueries({ queryKey: queryKeys.cores }),
        /** The warning: saved, but the server couldn't start it with the change. */
        done: (title: string, warning: string, note?: PortNote | null) => {
            const problems: string[] = []
            if (warning.trim()) problems.push(t("toast.proxyNotStarted", { why: warning.trim() }))
            if (note?.state === "closed") problems.push(portText(note, t))
            if (problems.length) toast.warning(title, { description: problems.join(" ") })
            else toast.success(title)
        },
    }
}

const PROXY_PROTOS = ["tcp"]

export function useAddProxy(nodeId: number, keep: KeepNote) {
    const { t } = useTranslation("server")
    const { refresh, done } = useProxyDone()
    return useMutation({
        mutationFn: async ({ port, blocked }: { port: number; blocked: boolean }) => {
            if (blocked) must(await toggleNodeProtocol(nodeId, "mtproto"))
            const { inbound } = must(await createCoreInbound({
                node_id: nodeId, protocol: "mtproto", listen: "0.0.0.0", port, egress_mode: "direct",
                remark: "Telegram proxy", settings: presetFor("mtproto"), is_disabled: false,
            }))
            const target = { tunnel_id: inbound.id }
            const [note, made] = await Promise.all([
                openPort(target, port, PROXY_PROTOS),
                // The proxy is there by now; its link can still be made on the page.
                addSharedUser(inbound.id).catch((error) => ({ reconcile_warning: why(error) ?? "" })),
            ])
            return { target, note, warning: made.reconcile_warning }
        },
        onSuccess: ({ target, note, warning }) => {
            keep(target, note)
            done(t("toast.proxyOn"), warning, note)
        },
        onSettled: refresh,
    })
}

export function useSwitchProxy(nodeId: number, keep: KeepNote) {
    const { t } = useTranslation("server")
    const { refresh, done } = useProxyDone()
    return useMutation({
        mutationFn: async ({ proxy, on, blocked }: { proxy: CoreInbound; on: boolean; blocked: boolean }) => {
            let warning = ""
            if (on && blocked) warning = must(await toggleNodeProtocol(nodeId, "mtproto")).reconcile_warning
            if (on === proxy.is_disabled) {
                const { node_id, protocol, listen, port, egress_mode, remark, settings } = proxy
                warning = must(await updateCoreInbound(proxy.id, { node_id, protocol, listen, port, egress_mode, remark, settings, is_disabled: !on })).reconcile_warning
            }
            return { warning, note: on ? await openPort({ tunnel_id: proxy.id }, proxy.port, PROXY_PROTOS) : null }
        },
        onSuccess: ({ warning, note }, { proxy, on }) => {
            keep({ tunnel_id: proxy.id }, note)
            done(t(on ? "toast.proxyOn" : "toast.proxyOff"), warning, note)
        },
        onError: (error, { on }) => toast.error(t(on ? "toast.proxyOnFailed" : "toast.proxyOffFailed"), { description: why(error) }),
        onSettled: refresh,
    })
}

export function useMakeProxyLink() {
    const { t } = useTranslation("server")
    const { refresh, done } = useProxyDone()
    return useMutation({
        mutationFn: async (inboundId: number) => (await addSharedUser(inboundId)).reconcile_warning,
        onSuccess: (warning) => done(t("toast.proxyLink"), warning),
        onError: (error) => toast.error(t("toast.proxyLinkFailed"), { description: why(error) }),
        onSettled: refresh,
    })
}
