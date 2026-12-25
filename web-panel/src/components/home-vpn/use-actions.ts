import { useEffect, useEffectEvent, useState } from "react"
import { useTranslation } from "react-i18next"
import {
    useChangeHomeVPNPerson,
    useHomeVPNCheck,
    useRemoveHomeVPNPerson,
    useReplaceHomeVPNLink,
    useRetryHomeVPN,
    useStartHomeVPNCheck,
    useTurnHomeVPN,
    useTurnHomeVPNPerson,
} from "@/lib/queries"
import { toast } from "@/lib/toast"
import type { HomeVPNPerson, HomeVPNPersonChange, HomeVPNView } from "@/lib/types/home-vpn"
import { problemOf, sayFailed, tell } from "./say"
import { portOf } from "./story"
import type { TabData } from "./types"

export function useTurn() {
    const { t } = useTranslation("homeVpn")
    const turn = useTurnHomeVPN()
    return {
        busy: turn.isPending,
        turn: (on: boolean) => void tell(turn.mutateAsync(on), t(on ? "toast.on" : "toast.off")),
        /** Where the switch stands, already while it is asked. */
        at: (view: HomeVPNView) => (turn.isPending ? turn.variables : view.state !== "switched_off"),
    }
}

export function useTurnPerson({ subscription_id: id, name, on }: HomeVPNPerson) {
    const { t } = useTranslation("homeVpn")
    const turn = useTurnHomeVPNPerson()
    return {
        busy: turn.isPending,
        on: turn.isPending ? turn.variables.on : on,
        turn: (next: boolean) => void tell(turn.mutateAsync({ id, on: next }), t(next ? "toast.personOn" : "toast.personOff", { name })),
    }
}

/** Saves what the edit dialog changed. Gives the person as they are now, or nothing when it failed. */
export function useChangePerson({ subscription_id: id, name }: HomeVPNPerson) {
    const { t } = useTranslation("homeVpn")
    const change = useChangeHomeVPNPerson()
    return {
        busy: change.isPending,
        change: async (what: HomeVPNPersonChange) => {
            const only = Object.keys(what).length === 1 && what.reset_used
            const saved = change.mutateAsync({ id, change: what })
            const done = await tell(saved, only ? t("toast.usageReset", { name }) : t("toast.personSaved", { name: what.name ?? name }))
            return done ? saved : undefined
        },
    }
}

export function useReplaceLink({ subscription_id: id, name }: HomeVPNPerson) {
    const { t } = useTranslation("homeVpn")
    const replace = useReplaceHomeVPNLink()
    return {
        busy: replace.isPending,
        replace: async () => {
            const link = replace.mutateAsync(id)
            return (await tell(link, t("toast.newLink", { name }))) ? link : undefined
        },
    }
}

export function useRemovePerson({ subscription_id: id, name }: HomeVPNPerson) {
    const { t } = useTranslation("homeVpn")
    const remove = useRemoveHomeVPNPerson()
    return { busy: remove.isPending, remove: () => tell(remove.mutateAsync(id), t("toast.personRemoved", { name })) }
}

/** Goes on with a stopped setup, or asks for the login when it is gone. */
export function useRetry({ askLogin }: Pick<TabData, "askLogin">) {
    const { t } = useTranslation("homeVpn")
    const retry = useRetryHomeVPN()
    const again = async () => {
        try {
            await retry.mutateAsync(undefined)
        } catch (error) {
            const { code } = problemOf(error)
            if (code === "vps_login_gone" || code === "vps_login") askLogin(true)
            return sayFailed(error)
        }
        toast.success(t("toast.goesOn"))
    }
    return { busy: retry.isPending, retry: () => void again() }
}

/** Calls this router from outside once more. */
export function useCallAgain(view: HomeVPNView, refresh: TabData["refresh"]) {
    const { t } = useTranslation("homeVpn")
    const [asked, setAsked] = useState(0)
    const start = useStartHomeVPNCheck()
    const waits = asked > 0 && !start.isPending
    const check = useHomeVPNCheck({ poll: true, enabled: waits })
    const answer = waits ? check.data : undefined
    const lost = waits && check.isError
    const done = answer?.state === "done" || lost

    const say = useEffectEvent(() => {
        const { result, call } = answer?.public_ip ?? {}
        if (lost || !result) toast.error(t("toast.failed"), { description: t("portClosed.noAnswer") })
        else if (result === "reached" || call === "ok") toast.success(t("portClosed.opened"))
        else if (call === "no_outside_line" || call === "no_address") toast.info(t("portClosed.cantCall"))
        else toast.warning(t("portClosed.still", { port: portOf(view) }))
        void refresh()
    })
    useEffect(() => {
        if (done) say()
    }, [done, asked])

    const call = async () => {
        try {
            await start.mutateAsync({ kind: "public_ip", port: view.port, call: true })
            setAsked((n) => n + 1)
        } catch (error) {
            sayFailed(error)
        }
    }
    return { busy: start.isPending || (waits && !done), call: () => void call() }
}

/** The router tries by itself. This only looks if it got through. */
export function useLookAgain({ refresh }: Pick<TabData, "refresh">) {
    const { t } = useTranslation("homeVpn")
    const [busy, setBusy] = useState(false)
    const look = async () => {
        setBusy(true)
        const view = await refresh()
        setBusy(false)
        if (!view) toast.error(t("unread"))
        else if (view.vps?.tunnel === "connected") toast.success(t("vpsDown.back"))
        else toast.info(t("vpsDown.still"), { description: t("vpsDown.waitsSub") })
    }
    return { busy, look: () => void look() }
}
