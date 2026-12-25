import { useEffect, useState } from "react"
import { panelSays } from "@/lib/panel-says"
import { useHomeVPNCheck, useStartHomeVPNCheck, useStopHomeVPNCheck } from "@/lib/queries/use-home-vpn"
import { toast } from "@/lib/toast"
import type { VPSResult } from "@/lib/types/home-vpn"
import { NO_ANSWERS } from "./answers"
import { useVPSPort } from "./use-vps-port"
import { said, vpsSays } from "./vpn-run"
import { NO_LOGIN, loginOf, readVPSAddress, typedLogin, vpsAddressText, type LoginDraft } from "./vps-draft"
import { useWizard } from "./wizard-context"
import { useT } from "./words"

/** Where a refusal belongs. The others are about the VPS as a whole. */
const FIELD: Partial<Record<VPSResult, "address" | "user" | "login">> = { foreign: "address", unreachable: "address", needs_root: "user", login_failed: "login" }

interface Problem {
    at: "address" | "user" | "login" | "vps"
    text: string
}

/** Signing in to a VPS. One press is one try, so a wrong password never locks anybody out. */
export function useVPS() {
    const { answers, update, model: m } = useWizard()
    const t = useT()
    const v = answers.vpnServer
    const on = v.way === "vps"
    const problem = m.vpnServer?.problem
    const missing = on && (problem === "vps" || problem === "login")

    const [address, setAddress] = useState(() => vpsAddressText(v.vps))
    const [user, setUser] = useState(v.vps.user)
    const [login, setLogin] = useState(NO_LOGIN)
    const [changing, setChanging] = useState(false)
    // What the router says counts from here on, until something is typed.
    const [asked, setAsked] = useState(false)
    const [typing, setTyping] = useState<Problem | null>(null)

    const form = missing || (on && changing)
    const { looking, pick } = useVPSPort(on)
    const edited = address.trim() !== vpsAddressText(v.vps) || user.trim() !== v.vps.user || typedLogin(login)
    const check = useHomeVPNCheck({ poll: form, enabled: form })
    const { mutateAsync: start, reset, isPending: starting } = useStartHomeVPNCheck()
    const { mutate: forget } = useStopHomeVPNCheck()
    const mine = check.data?.kind === "vps" ? check.data : undefined
    const checking = form && (starting || mine?.state === "running")
    // One that ran on through a reload.
    if (checking && !asked) setAsked(true)
    const done = form && asked && !checking && mine?.state === "done" ? mine : null
    const answer = done?.vps ?? null
    const ready = answer?.result === "ready" ? answer : null

    const says = (): Problem | null => {
        if (typing || !done || ready) return typing
        if (!answer) return { at: "vps", text: panelSays(done.error?.message ?? "") || t("vpnServer.vpsCheck.failed") }
        return { at: FIELD[answer.result] ?? "vps", text: vpsSays(answer, { user: user.trim(), sshPort: v.vps.sshPort }, t, login.by === "key") }
    }
    const wrong = says()

    useEffect(() => {
        if (!done) return
        if (!ready) {
            toast.error(t("vpnServer.vpsCheck.notReady"))
            return
        }
        const { login_id, port, system, port_taken_by } = ready
        update((a) => ({ vpnServer: { ...a.vpnServer, loginId: login_id, vps: { ...a.vpnServer.vps, port, system, takenBy: port_taken_by } } }))
        // eslint-disable-next-line react-hooks/set-state-in-effect -- the login has done its work
        setLogin(NO_LOGIN)
        setChanging(false)
        setAsked(false)
        toast.success(t("vpnServer.vpsCheck.readyToast"))
        // eslint-disable-next-line react-hooks/exhaustive-deps -- once for each answer
    }, [done])

    const typed = <T,>(set: (value: T) => void) => (value: T) => {
        set(value)
        setTyping(null)
        setAsked(false)
    }
    const send = async () => {
        if (checking) return
        const at = readVPSAddress(address)
        const name = user.trim()
        const stop: Problem | null = !at ? { at: "address", text: t("vpnServer.sign.notAddress") }
            : !name ? { at: "user", text: t("vpnServer.sign.noUser") }
            : !typedLogin(login) ? { at: "login", text: t(login.by === "key" ? "vpnServer.sign.noKey" : "vpnServer.sign.noPassword") }
            : null
        setTyping(stop)
        if (stop || !at) return
        // A port that was picked outlives the login.
        const { wanted } = v.vps
        update((a) => ({ vpnServer: { ...a.vpnServer, loginId: "", vps: { ...NO_ANSWERS.vpnServer.vps, ...at, user: name, wanted } } }))
        try {
            await start({
                kind: "vps", interface_id: m.line("domestic")?.portId ?? undefined, address: at.address, ssh_port: at.sshPort, ...loginOf(name, login),
                ...(wanted ? { port: wanted } : {}),
            })
            setAsked(true)
        } catch (e) {
            setAsked(false)
            setTyping({ at: "vps", text: said(e, t("review.noAnswer")) })
            toast.error(t("vpnServer.vpsCheck.failed"))
        }
        // The password is in what was sent.
        reset()
    }

    return {
        form, checking: checking || looking, wrong, address, user, login, send,
        pickPort: (port: number) => void pick(port),
        setAddress: typed(setAddress), setUser: typed(setUser), setLogin: typed<LoginDraft>(setLogin),
        result: answer?.result,
        foreign: answer?.result === "foreign",
        // The one in use stays good while its form is only open.
        why: checking || looking ? t("vpnServer.why.vpsChecking")
            : !form || (!missing && !edited) ? undefined
            : answer?.result === "foreign" ? t("vpnServer.why.iran") : t("vpnServer.why.vps"),
        change: () => {
            setAsked(false)
            setChanging(true)
            if (!v.loginId) return
            forget()
            update((a) => ({ vpnServer: { ...a.vpnServer, loginId: "" } }))
        },
    }
}

export type VPS = ReturnType<typeof useVPS>
