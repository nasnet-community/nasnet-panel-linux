import { Link } from "react-router"
import { useTranslation } from "react-i18next"
import { TEXT_ACTION } from "@/components/router/parts"
import { Button } from "@/components/ui/button"
import { SET_UP_VPN_SERVER } from "@/lib/home-vpn"
import { useSetUpHomeVPN } from "@/lib/queries"
import type { HomeVPNRun } from "@/lib/types/home-vpn"
import { problemWords, tell } from "./say"
import { Stages } from "./stages"
import { lineName, portOf, wayOf } from "./story"
import { MAIN } from "./styles"
import type { TabData } from "./types"
import { useRetry } from "./use-actions"

// Trying the same VPS again wouldn't help.
const OTHER_VPS = ["vps_host_key", "vps_unfit", "vps_in_use"]

/** Where the setup stopped, why, and the way on. */
export function Failed({ data, run }: { data: TabData; run: HomeVPNRun }) {
    const { t } = useTranslation("homeVpn")
    const { view, open } = data
    const again = useRetry(data)
    const setUp = useSetUpHomeVPN()
    const { error } = run
    const code = error?.code ?? ""
    const port = portOf(view, run)
    const way = wayOf(view, run)
    const free = Number(error?.params?.free) || 0
    const first = view.people[0]?.name

    const takePort = () => void tell(setUp.mutateAsync({
        on: true, way: "public_ip", person: first, host: view.own_domain ? view.host : "", port: free, site: view.site?.name ?? "", vps: null,
    }), t("toast.goesOn"))

    const retry = (main: boolean) => <Button variant={main ? "default" : "outline"} className={MAIN} loading={again.busy} onClick={again.retry}>{t("tryAgain")}</Button>
    const actions = () => {
        if (OTHER_VPS.includes(code)) return <Button asChild className={MAIN}><Link to={`${SET_UP_VPN_SERVER}&way=vps`}>{t("vpsDown.setUp")}</Link></Button>
        if (code === "no_site") return <><Button className={MAIN} onClick={() => open({ what: "site", retry: true })}>{t("failed.pickSite")}</Button>{retry(false)}</>
        if (code === "port_taken" && free) {
            // Setting it up needs somebody's name. Without one the wizard asks for it.
            const use = first && way === "public_ip"
                ? <Button className={MAIN} loading={setUp.isPending} onClick={takePort}>{t("failed.usePort", { port: free })}</Button>
                : <Button asChild className={MAIN}><Link to={SET_UP_VPN_SERVER}>{t("vpsDown.setUp")}</Link></Button>
            return <>{use}{retry(false)}</>
        }
        return retry(true)
    }

    return (
        <>
            <Stages run={run} port={port} line={lineName(view)} title={t("settingUp.setup")} />
            <div className="space-y-2 text-sm text-pretty text-text-secondary">
                {error && <p>{problemWords({ ...error, params: { port, ...error.params } }).next}</p>}
                {way === "vps" && !OTHER_VPS.includes(code) && (
                    <p>{t("failed.gone")} <Link to={SET_UP_VPN_SERVER} className={TEXT_ACTION}>{t("failed.otherWay")}</Link></p>
                )}
            </div>
            <div className="flex flex-wrap gap-2">{actions()}</div>
        </>
    )
}
