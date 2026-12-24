import { Link } from "react-router"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { SET_UP_VPN_SERVER } from "@/lib/home-vpn"
import type { HomeVPNView } from "@/lib/types/home-vpn"

/** The page before there is a VPN server, and what it still needs. */
export function NotSetUp({ view }: { view: Pick<HomeVPNView, "can_set_up" | "why_not"> }) {
    const { t } = useTranslation("homeVpn")
    const why = view.can_set_up ? "" : view.why_not
    const action = view.can_set_up ? { to: SET_UP_VPN_SERVER, text: t("notSetUp.setUp") }
        : why === "not_router_setup" ? { to: "/setup", text: t("notSetUp.setUpRouter") }
        : null
    return (
        <section className="space-y-4 rounded-xl border border-border bg-card p-6 shadow-sm">
            <div>
                <h2 className="text-xl font-semibold">{t("notSetUp.title")}</h2>
                <p className="mt-1.5 text-text-secondary">{t("notSetUp.lead")}{why && <> {t(`notSetUp.${why}`)}</>}</p>
            </div>
            {action && <Button asChild className="max-md:h-11 max-md:w-full"><Link to={action.to}>{action.text}</Link></Button>}
        </section>
    )
}
