import { ExternalLink } from "lucide-react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { RecordTable } from "@/pages/setup/server/parts"
import { MAIN } from "./styles"
import type { TabData } from "./types"
import { useCallAgain } from "./use-actions"

/** The modem lets nobody in, and what to look at there. */
export function PortClosed({ data: { view, network, overview, refresh, open } }: { data: TabData }) {
    const { t } = useTranslation("homeVpn")
    const again = useCallAgain(view, refresh)
    const byHand = view.modem?.opened_by === "by_hand"
    const line = view.line?.if_name
    const uplink = network?.uplinks.find((u) => u.if_name === line)
    const address = overview?.lines.find((l) => l.if_name === line)?.address
    const modem = view.modem?.opened_by !== "none" && uplink?.gateway
    return (
        <>
            {byHand && (
                <RecordTable
                    rows={[
                        { label: t("forward.proto"), value: "TCP" },
                        { label: t("forward.from"), value: String(view.port), copy: true },
                        ...(address ? [{ label: t("forward.to"), value: address, copy: true }] : []),
                        { label: t("forward.toPort"), value: String(view.port), copy: true },
                    ]}
                />
            )}
            <div className="flex flex-wrap gap-2">
                <Button className={MAIN} loading={again.busy} onClick={again.call}>{t("portClosed.check")}</Button>
                {modem
                    ? <Button asChild variant="outline" className={MAIN}><a href={`http://${modem}`} target="_blank" rel="noreferrer">{t("portClosed.openModem")}<ExternalLink aria-hidden /></a></Button>
                    : <Button variant="outline" className={MAIN} onClick={() => open({ what: "way" })}>{t("portClosed.otherWay")}</Button>}
            </div>
        </>
    )
}
