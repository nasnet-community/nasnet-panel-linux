import { useState } from "react"
import { useTranslation } from "react-i18next"
import { useQueryClient } from "@tanstack/react-query"
import { Button } from "@nasnet-community/ui"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Switch } from "@/components/ui/switch"
import { needsConfirm, verdictsFromError } from "@/lib/api/network"
import { panelSays } from "@/lib/panel-says"
import { useSetPanelAccess } from "@/lib/queries"
import { queryKeys } from "@/lib/queries/keys"
import { useLAN } from "@/lib/queries/use-network"
import { toast } from "@/lib/toast"
import type { LANView } from "@/lib/types/network"
import { PlainRow } from "./plain-row"

/** Whether the panel opens only from home. */
export function PanelLoginRow() {
    const { t } = useTranslation("settings")
    const qc = useQueryClient()
    const { data: lan, isLoadingError } = useLAN()
    const save = useSetPanelAccess()
    const [asking, setAsking] = useState(false)
    const title = t("router.panelLogin.title")
    const home = lan?.panel_home_only

    if (isLoadingError) return <PlainRow id="panel-login" title={title} value={t("router.unknown")} />
    // An older backend can't close it.
    if (home === undefined) return null

    const change = (homeOnly: boolean, confirmed: boolean) => save.mutate({ homeOnly, confirmed }, {
        onSuccess: ({ home_only }) => {
            // From outside the next answer may never come.
            qc.setQueryData<LANView>(queryKeys.networkLAN(), (old) => old && { ...old, panel_home_only: home_only })
            toast.success(t(home_only ? "router.panelLogin.closed" : "router.panelLogin.opened"))
            setAsking(false)
        },
        onError: (error) => {
            const said = verdictsFromError(error)
            // A busy router is a 409 too, and no question.
            if (!confirmed && needsConfirm(error) && said.some((v) => v.level === "confirm")) return setAsking(true)
            toast.error(t("router.panelLogin.failed"), { description: panelSays(said[0]?.message ?? error.message) })
        },
    })
    const says = home ? "home" : "anywhere"
    return (
        <>
            <PlainRow
                id="panel-login"
                title={title}
                value={t(`router.panelLogin.${says}`)}
                detail={<>{t(`router.panelLogin.${says}Detail`)} {t(`router.panelLogin.${says}Links`)}</>}
                action={<Switch checked={home} disabled={save.isPending} onCheckedChange={(next) => change(next, false)} aria-label={t("router.panelLogin.label")} />}
            />
            <Dialog open={asking} onOpenChange={(next) => !next && !save.isPending && setAsking(false)}>
                <DialogContent className="max-w-[480px]">
                    <DialogHeader className="pe-8 text-start">
                        <DialogTitle>{t("router.panelLogin.ask.title")}</DialogTitle>
                        <DialogDescription>{t("router.panelLogin.ask.text")}</DialogDescription>
                    </DialogHeader>
                    <DialogFooter className="max-sm:gap-2">
                        <Button variant="outline" className="max-md:h-11" onClick={() => setAsking(false)} disabled={save.isPending}>{t("router.panelLogin.ask.cancel")}</Button>
                        <Button className="max-md:h-11" onClick={() => change(true, true)} loading={save.isPending}>{t("router.panelLogin.ask.confirm")}</Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </>
    )
}
