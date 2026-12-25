import { useEffect, useState } from "react"
import { panelSays } from "@/lib/panel-says"
import { useHomeVPNCheck, useStartHomeVPNCheck } from "@/lib/queries/use-home-vpn"
import { toast } from "@/lib/toast"
import { loginGone, said, vpsSays } from "./vpn-run"
import { NO_LOGIN, loginOf } from "./vps-draft"
import { useWizard } from "./wizard-context"
import { useT } from "./words"

interface Pick {
    port: number
    /** The check about it runs. Until then the last answer is about another port. */
    sent: boolean
}

/** Another port on the VPS. The router looks there again with the login it still holds. */
export function useVPSPort(on: boolean) {
    const { answers, update, model: m } = useWizard()
    const t = useT()
    const { vps, loginId } = answers.vpnServer
    const [picked, setPicked] = useState<Pick | null>(null)
    // Another way in is chosen meanwhile, and its check ended this one.
    if (picked && !on) setPicked(null)

    const { data } = useHomeVPNCheck({ poll: true, enabled: !!picked })
    const { mutateAsync: start } = useStartHomeVPNCheck()
    const mine = data?.kind === "vps" ? data : undefined
    const over = !!picked?.sent && !!data && mine?.state !== "running"

    const askLogin = (port: number) => {
        // The new login looks at this port too.
        update((a) => ({ vpnServer: { ...a.vpnServer, loginId: "", vps: { ...a.vpnServer.vps, wanted: port } } }))
        toast.error(t("vpnServer.vpsCheck.loginForPort"))
    }
    const stays = (why: string) => void toast.error(t("vpnServer.vpsCheck.portStays"), { description: why })

    useEffect(() => {
        if (!picked || !over) return
        const { port: wanted } = picked
        const found = mine?.vps
        if (found?.result === "ready") {
            const { login_id, port, system, port_taken_by } = found
            update((a) => ({ vpnServer: { ...a.vpnServer, loginId: login_id, vps: { ...a.vpnServer.vps, port, system, wanted, takenBy: port_taken_by } } }))
            toast[port === wanted ? "success" : "info"](t("vpnServer.vpsCheck.otherPort", { port }))
        } else if (found?.result === "login_failed" || mine?.error?.code === "vps_login_gone") askLogin(wanted)
        else stays(found ? vpsSays(found, vps, t) : panelSays(mine?.error?.message ?? "") || t("vpnServer.vpsCheck.failed"))
        // eslint-disable-next-line react-hooks/set-state-in-effect -- the pick has its answer
        setPicked(null)
        // eslint-disable-next-line react-hooks/exhaustive-deps -- once for each answer
    }, [over])

    const pick = async (port: number) => {
        const asked: Pick = { port, sent: false }
        const now = (next: Pick | null) => setPicked((old) => (old === asked ? next : old))
        setPicked(asked)
        try {
            await start({
                kind: "vps", interface_id: m.line("domestic")?.portId ?? undefined, address: vps.address, ssh_port: vps.sshPort, ...loginOf(vps.user, NO_LOGIN),
                port, login_id: loginId,
            })
            now({ ...asked, sent: true })
        } catch (e) {
            now(null)
            if (loginGone(e)) askLogin(port)
            else stays(said(e, t("review.noAnswer")))
        }
    }
    return { looking: !!picked, pick }
}
