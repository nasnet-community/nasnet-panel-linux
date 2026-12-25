import { useEffect, useRef, useState } from "react"
import { panelSays } from "@/lib/panel-says"
import { useHomeVPNCheck, useStartHomeVPNCheck } from "@/lib/queries/use-home-vpn"
import { toast } from "@/lib/toast"
import type { PublicIPCheck } from "@/lib/types/home-vpn"
import { VPN_PORT } from "./model"
import { said } from "./vpn-run"
import { useWizard } from "./wizard-context"
import { useT } from "./words"

/** Whether people can come straight in over the home line. Asked when it is picked, and again for another line or port. */
export function usePublicIP() {
    const { answers, update, model: m } = useWizard()
    const t = useT()
    const v = answers.vpnServer
    const on = v.way === "public_ip"
    const port = v.port || VPN_PORT
    const line = m.line("domestic")
    const home = line?.portId ?? undefined
    const outside = m.line("starlink")?.portId ?? undefined
    const key = `${home} ${outside} ${port}`

    const check = useHomeVPNCheck({ poll: on, enabled: on })
    const { mutate: start, isPending: starting, error: refused, submittedAt } = useStartHomeVPNCheck()
    // The last one asked for is known by its key. One that wasn't taken isn't stored, or an older answer would pass for it.
    const mine = check.data?.kind === "public_ip" && check.data.state !== "idle" ? check.data : undefined
    const same = v.checked === key
    // The router keeps the last answer, so coming back to this page asks nothing.
    const missing = !same || check.isError || (check.isSuccess && !mine)

    const ask = (call: boolean) => start({ kind: "public_ip", interface_id: home, outside_interface_id: outside, port, call }, {
        onSuccess: () => update((a) => {
            const old = a.vpnServer
            return { vpnServer: { ...old, checked: key, again: call, anyway: old.checked === key && old.anyway } }
        }),
    })
    const asked = useRef("")
    useEffect(() => {
        if (!on) asked.current = ""
        if (!on || !missing || asked.current === key) return
        asked.current = key
        ask(same && v.again)
    })

    const done = same && !starting && mine?.state === "done"
    const answer = done ? mine.public_ip : null
    // Stays on the page while it is asked once more.
    const [last, setLast] = useState<{ key: string; answer: PublicIPCheck } | null>(null)
    if (answer && answer !== last?.answer) setLast({ key, answer })
    const lost = same && !answer && (missing || done)
    const failed = on && !starting && (!!refused || lost)
    const broken = refused ?? check.error
    const reason = !failed ? "" : broken ? said(broken, "") : panelSays(mine?.error?.message ?? "")
    const result = answer ?? (last?.key === key ? last.answer : null)
    const checking = on && !answer && !failed

    const none = result?.result === "no_public_ip" && !v.anyway
    // No port forward helps while something here has the port.
    const taken = !none && !!result?.port_taken_by
    const guide = !taken && (result?.result === "forward_needed" || (result?.result === "no_public_ip" && v.anyway))

    const pressed = useRef(false)
    const say = () => {
        if (failed) toast.error(t("vpnServer.check.failed", { line: line?.name ?? "" }))
        else if (taken) toast.info(t("vpnServer.taken.title", { port }))
        else if (guide) toast.info(t("vpnServer.guide.still"))
        else if (none) toast.info(t("vpnServer.none.still", { line: line?.name ?? "" }))
        else if (result?.result === "not_reached") toast.info(t("vpnServer.notReached.title"))
        else toast.success(result?.result === "reached" ? t("vpnServer.check.open", { port }) : t("vpnServer.check.fine"))
    }
    useEffect(() => {
        if (checking || !pressed.current) return
        pressed.current = false
        say()
        // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the answer is there
    }, [checking, submittedAt])

    return {
        result, checking, failed, reason, none, taken, guide, port,
        /** Why the way on is closed. A check that didn't work never closes it. */
        why: checking ? t("vpnServer.why.checking", { line: line?.name ?? "" }) : none ? t("vpnServer.why.none") : taken ? t("vpnServer.why.port")
            : guide && !v.again && !failed ? t("vpnServer.why.modem") : undefined,
        again: () => {
            pressed.current = true
            ask(true)
        },
        /** Another port is another question, so the check starts by itself. */
        pickPort: (next: number) => {
            pressed.current = true
            update((a) => ({ vpnServer: { ...a.vpnServer, port: next } }))
        },
    }
}

export type PublicIP = ReturnType<typeof usePublicIP>
