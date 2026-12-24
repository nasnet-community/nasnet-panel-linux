import { useTranslation } from "react-i18next"
import { Clock, TriangleAlert } from "lucide-react"
import { Reveal } from "@/components/motion"
import type { HomeVPNState, HomeVPNView } from "@/lib/types/home-vpn"
import { PathRow, TextLink } from "./parts"
import { vpnServerWords } from "./vpn-server-words"

const BAND: Partial<Record<HomeVPNState, "settingUp" | "failed" | "needsLogin">> = { setting_up: "settingUp", failed: "failed", needs_login: "needsLogin" }

/** The dashboard's row for people away from home. While it is set up the band speaks for it. */
export function RouterVPNServer({ view }: { view: HomeVPNView | undefined }) {
    const { t } = useTranslation("dashboard")
    if (!view?.state || view.state === "not_set_up" || BAND[view.state]) return null
    return <PathRow title={t("vpnServer.title")} {...vpnServerWords(view)} to="/vpn-server" />
}

/** Says that the setup still runs, or waits for somebody. */
export function VPNServerBand({ view }: { view: HomeVPNView | undefined }) {
    const { t } = useTranslation("dashboard")
    const key = view && BAND[view.state]
    const Icon = key === "settingUp" ? Clock : TriangleAlert
    return (
        <Reveal open={!!key}>{key && (
            <p role="status" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border bg-card px-4 py-2.5 text-sm">
                <Icon className={`size-4 shrink-0 ${key === "settingUp" ? "text-muted-foreground" : "text-warning-text"}`} aria-hidden />
                <span className="min-w-0 flex-1">{t(`vpnServer.band.${key}.text`)}</span>
                <TextLink to="/vpn-server">{t(`vpnServer.band.${key}.link`)}</TextLink>
            </p>
        )}</Reveal>
    )
}
