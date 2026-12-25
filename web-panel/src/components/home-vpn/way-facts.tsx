import { useTranslation } from "react-i18next"
import { Globe, Server, TriangleAlert } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@nasnet-community/ui"
import { Segment } from "@/components/router/parts"
import { Button } from "@/components/ui/button"
import { ltr } from "@/lib/net-format"
import { CopyValue, Mono } from "@/pages/setup/server/parts"
import { lineName, portOf } from "./story"
import type { TabData } from "./types"

/** What people connect through, and the address and port they end up at. */
export function WayFacts({ data: { kind, view, open } }: { data: TabData }) {
    const { t } = useTranslation("homeVpn")
    const way = view.way || "public_ip"
    // The port of a VPS is opened by its install, not by a modem here.
    const port = kind === "switched_off" ? "off"
        : way === "vps" ? "onVps"
        : kind === "port_closed" ? "closed"
        : view.modem?.opened_by === "none" || kind === "line_down" ? "plain" : "onModem"
    return (
        <div>
            <p className="mb-1.5 text-sm font-semibold">{t("fact.way")}</p>
            <Segment
                size="lg"
                label={t("fact.way")}
                value={way}
                options={[
                    { value: "public_ip", label: t("way.public_ip"), icon: Globe },
                    { value: "vps", label: t("way.vps"), icon: Server },
                ]}
                // Only asks. It stays where it is until the wizard is through with the other one.
                onChange={() => open({ what: "way" })}
            />
            <div className="mt-2 flex items-center gap-2 rounded-md border border-border bg-surface-alt py-2 ps-3.5 pe-1.5">
                <div className="min-w-0 flex-1">
                    {view.host && <p className="font-medium [overflow-wrap:anywhere]"><Mono>{view.host}</Mono></p>}
                    <p className="text-sm text-text-secondary">{t(`fact.port.${port}`, { port: portOf(view), line: lineName(view) })}</p>
                </div>
                {view.host && <CopyValue value={view.host} />}
            </div>
        </div>
    )
}

/** A target that went bad stays in sight. The good one is behind the three dots. */
export function TargetProblem({ data: { view, open } }: { data: TabData }) {
    const { t } = useTranslation("homeVpn")
    if (!view.site || view.site.ok) return null
    return (
        <Alert variant="warning">
            <TriangleAlert />
            <AlertTitle>{t("fact.site")}</AlertTitle>
            <AlertDescription>
                <p className="[overflow-wrap:anywhere]">{t("fact.siteBad", { site: ltr(view.site.name) })}</p>
                <Button variant="outline" size="sm" className="mt-2.5 max-md:h-11" onClick={() => open({ what: "site" })}>{t("fact.siteOther")}</Button>
            </AlertDescription>
        </Alert>
    )
}
