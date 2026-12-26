import { useTranslation } from "react-i18next"
import { Rows } from "@/components/motion"
import { DeviceIcon } from "@/components/network/device-icon"
import { SignalBars } from "@/components/network/signal-bars"
import { Section } from "@/components/router/parts"
import { ltr } from "@/lib/net-format"
import { useWifiClients } from "@/lib/queries/use-network"
import { bandLabel } from "@/lib/wifi"
import { howLong } from "@/lib/when"

/** Who is on the router's Wi-Fi now, on which network and how well. */
export function WifiClientsCard() {
    const { t } = useTranslation("router")
    const clients = useWifiClients()
    const list = clients.data
    if (!list) return null
    return (
        <Section title={t("wifi.clients.title")} note={list.length > 0 && t("wifi.clients.note")}>
            {list.length === 0 ? <p className="py-2 text-sm text-text-secondary">{t("wifi.clients.none")}</p> : (
                <Rows on={list.map((c) => c.mac).join()} className="divide-y divide-border-subtle border-t border-border-subtle">
                    {list.map((c) => (
                        <li key={c.mac} className="grid min-h-14 grid-cols-[32px_minmax(0,1fr)_auto] items-center gap-x-4 py-2 text-sm md:grid-cols-[32px_minmax(0,1fr)_minmax(0,1fr)_120px]">
                            <DeviceIcon names={[c.name]} />
                            <div className="min-w-0">
                                <p className="truncate text-base font-medium"><bdi>{c.name}</bdi></p>
                                <p className="truncate text-xs text-text-secondary md:hidden"><bdi>{c.network}</bdi>{t("lines.comma")}{bandLabel(c.band)}</p>
                                <p className="font-mono text-xs text-text-secondary max-md:hidden"><bdi dir="ltr">{c.ip || c.mac}</bdi></p>
                            </div>
                            <div className="min-w-0 max-md:hidden">
                                <p className="truncate"><bdi>{c.network}</bdi></p>
                                <p className="text-xs text-text-secondary">{bandLabel(c.band)}</p>
                            </div>
                            <div className="grid justify-items-end gap-1 text-xs text-text-secondary">
                                <span className="flex items-end gap-2 tabular-nums"><SignalBars dbm={c.signal_dbm} />{ltr(`${c.signal_dbm} dBm`)}</span>
                                <span>{howLong(c.seconds)}</span>
                            </div>
                        </li>
                    ))}
                </Rows>
            )}
        </Section>
    )
}
