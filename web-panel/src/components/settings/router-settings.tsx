import { useState } from "react"
import { Link } from "react-router"
import { useTranslation } from "react-i18next"
import { Button, Switch } from "@nasnet-community/ui"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { useNetworkState, usePortForwards, useVPNProfiles, useVPNStatus } from "@/lib/queries/use-network"
import { useSaveSettings } from "@/lib/queries/use-settings"
import { FAILOVER_KEY } from "@/components/mode/advanced-in-use"
import { isDomesticSlot } from "@/lib/network-labels"
import { toast } from "@/lib/toast"
import { cardById, on } from "./catalog"
import { PanelLoginRow } from "./panel-login-row"
import { PlainRow, RowButton } from "./plain-row"
import { usePage } from "./settings-card"
import { SetupRow } from "./setup-row"
import { useVPNServerSetting } from "./use-vpn-server-setting"
import { VPNServerRow } from "./vpn-server-row"

/** Settings, Router: failover, and where the rest of the router is set. */
export function RouterSettings() {
    const { t } = useTranslation("settings")
    const { ctx } = usePage()
    const state = useNetworkState()
    const vpns = useVPNProfiles()
    const vpnStatus = useVPNStatus()
    const forwards = usePortForwards()
    const vpnServer = useVPNServerSetting()
    const [open, setOpen] = useState(false)

    const lines = state.data?.uplinks
    const domestic = lines?.filter((u) => isDomesticSlot(u.slot)) ?? []
    const line = domestic.length === 1 ? domestic[0].label || domestic[0].if_name : t("router.failover.line")
    const down = lines?.filter((u) => !u.healthy).length ?? 0
    const vpnsOn = vpns.data?.filter((v) => v.enabled).length
    const forwardsOn = forwards.data?.filter((f) => f.enabled).length ?? 0
    const unread = (failed: boolean) => (failed ? t("router.unknown") : <span aria-hidden>…</span>)

    return (
        <>
            <div className="@container rounded-2xl border border-border bg-card px-6 py-2 shadow-sm">
                <PlainRow
                    id="failover"
                    title={t("router.failover.title")}
                    value={t(on(ctx.values[FAILOVER_KEY]) ? "router.failover.on" : "router.failover.off", { line })}
                    detail={t("router.failover.hint")}
                    action={<RowButton onClick={() => setOpen(true)}>{t("router.failover.change")}</RowButton>}
                />
                <PlainRow
                    title={t("router.lines.title")}
                    value={!lines ? unread(state.isError)
                        : lines.length === 0 ? t("router.lines.none")
                        : t(down ? "router.lines.someDown" : "router.lines.allUp", { count: lines.length, down })}
                    detail={t("router.lines.detail")}
                    action={<RowButton asChild><Link to="/wan">{t("router.lines.open")}</Link></RowButton>}
                />
                <PlainRow
                    title={t("router.vpns.title")}
                    value={vpnsOn === undefined ? unread(vpns.isError)
                        : vpnsOn === 0 ? t("router.vpns.none")
                        : vpnsOn === 1 ? t("router.vpns.one")
                        : t(`router.vpns.${vpnStatus.data?.strategy ?? "order"}`, { count: vpnsOn })}
                    detail={t("router.vpns.detail")}
                    action={<RowButton asChild><Link to="/wan#vpn">{t("router.vpns.open")}</Link></RowButton>}
                />
                <PlainRow
                    title={t("router.forwards.title")}
                    value={!forwards.data ? unread(forwards.isError)
                        : forwards.data.length === 0 ? t("router.forwards.none")
                        : t("router.forwards.count", { on: forwardsOn, off: forwards.data.length - forwardsOn })}
                    detail={t("router.forwards.detail")}
                    action={<RowButton asChild><Link to="/lan#forwards">{t("router.forwards.open")}</Link></RowButton>}
                />
                {vpnServer && <VPNServerRow advanced />}
                <PanelLoginRow />
                <SetupRow />
            </div>
            <p className="px-6 text-sm text-muted-foreground">
                {t("router.developers")}{" "}
                <Link to="/router/flow" className="items-center rounded-sm max-md:inline-flex max-md:min-h-11 underline decoration-border-strong underline-offset-4 hover:text-foreground">
                    {t("router.flow")}
                </Link>
            </p>
            {open && <FailoverDialog line={line} onClose={() => setOpen(false)} />}
        </>
    )
}

function FailoverDialog({ line, onClose }: { line: string; onClose: () => void }) {
    const { t } = useTranslation("settings")
    const { ctx } = usePage()
    const save = useSaveSettings()
    const saved = on(ctx.values[FAILOVER_KEY])
    const [use, setUse] = useState(saved)

    const submit = () => save.mutate({ [FAILOVER_KEY]: String(use) }, {
        onSuccess: () => {
            const effect = cardById("failover")?.effect?.({ [FAILOVER_KEY]: String(use) }, ctx.values, [FAILOVER_KEY], ctx)
            toast.success(t("router.failover.saved"), { description: effect?.text })
            onClose()
        },
        onError: (error) => toast.error(t("router.failover.failed"), { description: error.message }),
    })

    return (
        <Dialog open onOpenChange={(next) => !next && onClose()}>
            <DialogContent className="max-w-[480px]">
                <DialogHeader className="pe-8 text-start">
                    <DialogTitle>{t("router.failover.title")}</DialogTitle>
                    <DialogDescription>{t("router.failover.hint")}</DialogDescription>
                </DialogHeader>
                <label className="flex min-h-11 cursor-pointer items-center justify-between gap-4 font-medium">
                    {t("router.failover.label", { line })}
                    <Switch checked={use} onCheckedChange={setUse} aria-label={t("router.failover.label", { line })} />
                </label>
                <DialogFooter className="max-sm:gap-2">
                    <Button variant="outline" className="max-md:h-11" onClick={onClose} disabled={save.isPending}>{t("router.failover.cancel")}</Button>
                    <Button className="max-md:h-11" onClick={submit} disabled={use === saved} loading={save.isPending}>{t("router.failover.save")}</Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}
