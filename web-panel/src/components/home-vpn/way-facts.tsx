import { useTranslation } from "react-i18next"
import { TextAction } from "@/components/router/parts"
import { Fact, Facts, Mono } from "@/pages/setup/server/parts"
import { lineName, portOf, wayOf } from "./story"
import type { TabData } from "./types"

/** How phones get in: the way, the address and the site. */
export function WayFacts({ data: { kind, view, open } }: { data: TabData }) {
    const { t } = useTranslation("homeVpn")
    const vps = view.way === "vps"
    const port = portOf(view)
    const openOn = kind === "switched_off" ? "off" : vps ? "onVps" : kind === "port_closed" ? "closed" : view.modem?.opened_by === "none" || kind === "line_down" ? "plain" : "onModem"
    return (
        <Facts className="md:[&>div]:grid-cols-[80px_minmax(0,1fr)_auto]">
            <Fact label={t("fact.way")} value={t(`way.${view.way || "public_ip"}`)} onChange={() => open({ what: "way" })} />
            <Fact
                label={t("fact.address")}
                value={<Mono>{view.host}</Mono>}
                detail={t(`fact.port.${openOn}`, { port, line: lineName(view) })}
                // The address of a VPS is the VPS's own.
                onChange={vps ? undefined : () => open({ what: "address" })}
            />
            {view.site && (
                <Fact
                    label={t("fact.site")}
                    value={<bdi dir="ltr">{view.site.name}</bdi>}
                    detail={t("fact.siteSub")}
                    problem={view.site.ok ? undefined : { level: "warn", text: t("fact.siteBad") }}
                    onChange={() => open({ what: "site" })}
                />
            )}
        </Facts>
    )
}

export function RemoveLink({ data: { view, run, open } }: { data: TabData }) {
    const { t } = useTranslation("homeVpn")
    return <TextAction className="mt-auto self-start" onClick={() => open({ what: "remove", view, way: wayOf(view, run) })}>{t("remove.button")}</TextAction>
}
