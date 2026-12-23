import { useTranslation } from "react-i18next"
import { Swap } from "@/components/motion"
import { Button } from "@/components/ui/button"
import { panelSays } from "@/lib/panel-says"
import { useClaimNasNetVPN, useStopNasNetVPN } from "@/lib/queries/use-network"
import { toast } from "@/lib/toast"
import { clock } from "@/lib/when"
import { ltr } from "@/lib/net-format"
import type { NasNetVPN } from "@/lib/types/network"

/** Where the free VPN is while it isn't here yet. */
export function NasNetSays({ view }: { view: NasNetVPN }) {
    return <Swap fit on={view.status}><Says view={view} /></Swap>
}

function Says({ view }: { view: NasNetVPN }) {
    const { t } = useTranslation("router")
    if (!view.supported) return <>{t("nasnet.unsupported")} {view.reason && <bdi>{panelSays(view.reason)}</bdi>}</>
    if (view.status === "getting") return t("nasnet.getting")
    if (view.status === "failed") {
        return <>{t("nasnet.failed")} {view.reason && <bdi>{panelSays(view.reason)}</bdi>}{view.next_try_at && <> {t("nasnet.nextTry", { time: ltr(clock(view.next_try_at)) })}</>}</>
    }
    return t("nasnet.none")
}

/** Ask for it, try again now, or give up on it. */
export function NasNetActions({ view, main }: { view: NasNetVPN; main?: boolean }) {
    const { t } = useTranslation("router")
    const claim = useClaimNasNetVPN()
    const stop = useStopNasNetVPN()
    if (!view.supported) return null
    const failed = (error: Error) => toast.error(t("line.failed"), { description: error.message })
    const ask = () => claim.mutate(undefined, { onSuccess: () => toast.success(t("nasnet.asked")), onError: failed })
    const giveUp = () => stop.mutate(undefined, { onSuccess: () => toast.success(t("nasnet.stopped")), onError: failed })
    const size = main ? "default" : "sm"
    return (
        <span className="flex flex-wrap gap-2">
            {view.status !== "getting" && (
                <Button variant={main ? "default" : "outline"} size={size} className="max-md:h-11" loading={claim.isPending} onClick={ask}>
                    {t(view.status === "failed" ? "nasnet.tryNow" : "nasnet.get")}
                </Button>
            )}
            {(view.status === "getting" || view.status === "failed") && (
                <Button variant={main ? "outline" : "ghost"} size={size} className="max-md:h-11" loading={stop.isPending} onClick={giveUp}>{t("nasnet.stop")}</Button>
            )}
        </span>
    )
}
