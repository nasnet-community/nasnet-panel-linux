import { useEffect, useEffectEvent, useState } from "react"
import { useHomeVPNCheck, useRetryHomeVPN, useSetUpHomeVPN, useStartHomeVPNCheck } from "@/lib/queries/use-home-vpn"
import { toast } from "@/lib/toast"
import type { VPNServerRequest } from "@/lib/types/home-vpn"
import { said } from "./vpn-run"
import { NO_LOGIN, loginOf, typedLogin } from "./vps-draft"
import { useT } from "./words"

interface Again {
    user: string
    /** Another port goes with the whole request, and names a login by the id that only a check gives. */
    move: VPNServerRequest | null
    line: number | null | undefined
    /** The router holds the login under this id now. */
    onHeld: (loginId: string) => void
}

/** Signs in to the VPS once more, and the job goes on. */
export function useSignInAgain({ user, move, line, onHeld }: Again) {
    const t = useT()
    const retry = useRetryHomeVPN()
    const setUp = useSetUpHomeVPN()
    const start = useStartHomeVPNCheck()
    const [login, setLogin] = useState(NO_LOGIN)
    const [wrong, setWrong] = useState("")
    const [asked, setAsked] = useState(false)
    const check = useHomeVPNCheck({ poll: true, enabled: asked })
    const answer = asked && check.data && check.data.state !== "running" ? check.data : null
    const busy = retry.isPending || start.isPending || setUp.isPending || asked

    const failed = (why: string) => {
        setWrong(why)
        toast.error(t("vpnServer.failed.notAgain"))
    }
    const answered = useEffectEvent(async () => {
        setAsked(false)
        const vps = answer?.vps
        if (!move?.vps || vps?.result !== "ready") {
            const result = vps?.result === "login_failed" && login.by === "key" ? "key_failed" : vps?.result
            failed(result && result !== "ready"
                ? t(`vpnServer.vpsCheck.${result}`, { user, system: vps?.system || t("vpnServer.vpsCheck.unknownSystem"), port: String(move?.vps?.ssh_port ?? 22) })
                : t("vpnServer.vpsCheck.failed"))
            return
        }
        onHeld(vps.login_id)
        try {
            await setUp.mutateAsync({ ...move, vps: { ...move.vps, login_id: vps.login_id } })
            toast.success(t("vpnServer.failed.againToast"))
        } catch (e) {
            failed(said(e, t("review.noAnswer")))
        }
    })
    useEffect(() => {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- the check has done its work
        if (answer) void answered()
    }, [answer])

    const send = async () => {
        if (busy) return
        if (!typedLogin(login)) {
            setWrong(t(login.by === "key" ? "vpnServer.sign.noKey" : "vpnServer.sign.noPassword"))
            return
        }
        try {
            if (move?.vps) {
                await start.mutateAsync({ kind: "vps", interface_id: line ?? undefined, address: move.vps.address, ssh_port: move.vps.ssh_port, ...loginOf(user, login) })
                setAsked(true)
            } else {
                await retry.mutateAsync(loginOf(user, login))
                toast.success(t("vpnServer.failed.againToast"))
            }
        } catch (e) {
            failed(said(e, t("review.noAnswer")))
        }
        // The password is in what was sent.
        retry.reset()
        start.reset()
    }
    return { login, wrong, busy, send, type: (next: typeof login) => { setLogin(next); setWrong("") } }
}
