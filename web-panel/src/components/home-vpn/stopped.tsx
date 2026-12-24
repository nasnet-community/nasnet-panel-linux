import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Link } from "react-router"
import { CircleAlert } from "lucide-react"
import { Reveal } from "@/components/motion"
import { Button } from "@/components/ui/button"
import { SET_UP_VPN_SERVER } from "@/lib/home-vpn"
import { useLeaveHomeVPNRun, useSetUpHomeVPN } from "@/lib/queries"
import type { HomeVPNView } from "@/lib/types/home-vpn"
import { problemWords, tell } from "./say"
import { LoginForm } from "./sign-in"
import { lineName } from "./story"
import type { TabData } from "./types"
import { useRetry } from "./use-actions"

interface StoppedProps extends Pick<TabData, "view" | "run"> {
    stopped: NonNullable<HomeVPNView["stopped"]>
}

/** A change that didn't get through. What worked before goes on, so this only waits for an answer. */
export function Stopped({ view, run, stopped }: StoppedProps) {
    const { t } = useTranslation("homeVpn")
    const [signsIn, signIn] = useState(false)
    const again = useRetry({ askLogin: signIn })
    const leave = useLeaveHomeVPNRun()
    const setUp = useSetUpHomeVPN()
    const error = run?.phase === "failed" || run?.phase === "needs_login" ? run.error : null
    const { title, next } = error ? problemWords(error) : {}
    const waits = again.busy || setUp.isPending || leave.isPending

    // Trying again would ask for the taken port once more.
    const free = error?.code === "port_taken" ? Number(error.params?.free) || 0 : 0
    const person = view.people[0]?.name
    const same = stopped.way === view.way
    const takePort = () => void tell(setUp.mutateAsync({
        on: true, way: "public_ip", person, host: same && view.own_domain ? view.host : "", port: free, site: same ? view.site?.name ?? "" : "", vps: null,
    }), t("toast.goesOn"))
    const usePort = stopped.way === "public_ip" && person
        ? <Button size="sm" variant="outline" loading={setUp.isPending} disabled={waits} onClick={takePort}>{t("failed.usePort", { port: free })}</Button>
        : <Button asChild size="sm" variant="outline"><Link to={SET_UP_VPN_SERVER + (stopped.way === "vps" ? "&way=vps" : "")}>{t("vpsDown.setUp")}</Link></Button>
    return (
        <div role="note" className="rounded-xl border border-border bg-surface px-4 py-3 md:px-6">
            <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
                <p className="grid min-w-0 flex-1 basis-80 grid-cols-[18px_minmax(0,1fr)] gap-3 text-sm text-pretty text-text-secondary">
                    <CircleAlert aria-hidden className="mt-px size-[18px]" />
                    <span>
                        {t(`stopped.${stopped.way === view.way ? "same" : stopped.way}`)}
                        {title && ` ${title}. ${next}`}
                        {stopped.on_vps && ` ${t("stopped.onVps")}`}
                    </span>
                </p>
                <div className="flex flex-wrap gap-2 max-md:w-full max-md:[&>button]:h-11 max-md:[&>button]:w-full">
                    {free > 0 && usePort}
                    {!signsIn && (stopped.needs === "login"
                        ? <Button size="sm" variant="outline" disabled={waits} onClick={() => signIn(true)}>{t("stopped.signIn")}</Button>
                        : <Button size="sm" variant="outline" loading={again.busy} disabled={waits} onClick={again.retry}>{t("tryAgain")}</Button>)}
                    <Button size="sm" variant="ghost" loading={leave.isPending} disabled={waits} onClick={() => void tell(leave.mutateAsync(), t("toast.changeLeft"))}>{t("stopped.leave")}</Button>
                </div>
            </div>
            <Reveal open={signsIn} className="max-w-[440px] pt-5 pb-2"><LoginForm user="" line={lineName(view)} /></Reveal>
        </div>
    )
}
