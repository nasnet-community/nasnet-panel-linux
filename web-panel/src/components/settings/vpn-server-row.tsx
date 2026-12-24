import { Link } from "react-router"
import { useTranslation } from "react-i18next"
import { toneText } from "@/components/dashboard/tone"
import { vpnServerWords, type VPNServerWords } from "@/components/dashboard/vpn-server-words"
import { SET_UP_VPN_SERVER } from "@/lib/home-vpn"
import { useHomeVPN } from "@/lib/queries"
import { PlainRow, RowButton } from "./plain-row"

const REASONS = ["no_domestic_line", "not_router_setup"]
const Said = ({ tone, children }: { tone: VPNServerWords["tone"]; children: string }) => <span className={tone === "warn" || tone === "bad" ? toneText(tone) : undefined}>{children}</span>

/** "VPN server" in the settings: set it up, or open its tab. */
export function VPNServerRow({ advanced = false }: { advanced?: boolean }) {
    const { t } = useTranslation("settings")
    const { data: view, isError } = useHomeVPN({ poll: true })
    const row = { id: "vpn-server", title: t("router.vpnServer.title") }

    if (!view) return <PlainRow {...row} value={isError ? t("router.unknown") : <span aria-hidden>…</span>} />
    if (view.state === "not_set_up") {
        const why = !view.can_set_up && REASONS.includes(view.why_not) ? view.why_not : "lead"
        return (
            <PlainRow
                {...row}
                value={t("router.vpnServer.notSetUp")}
                detail={t(`router.vpnServer.${why}`)}
                action={view.can_set_up && <RowButton asChild><Link to={SET_UP_VPN_SERVER}>{t("router.vpnServer.setUp")}</Link></RowButton>}
            />
        )
    }
    const { sub, end, tone } = vpnServerWords(view)
    const open = <RowButton asChild><Link to="/vpn-server">{t(advanced ? "router.vpnServer.openTab" : "router.vpnServer.open")}</Link></RowButton>
    if (!advanced || view.state !== "on") return <PlainRow {...row} value={<Said tone={tone}>{end}</Said>} detail={sub} action={open} />
    return (
        <PlainRow
            {...row}
            value={t(`router.vpnServer.on.${view.way === "vps" ? "vps" : "public_ip"}`)}
            detail={tone === "good" ? t("router.vpnServer.detail", { port: String(view.vps?.port || view.port) }) : <Said tone={tone}>{sub}</Said>}
            action={open}
        />
    )
}
