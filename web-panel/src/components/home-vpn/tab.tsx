import { useTranslation } from "react-i18next"
import { Section } from "@/components/router/parts"
import { Aside } from "./aside"
import { Hero } from "./hero"
import { PeopleCard } from "./people-card"
import { Stopped } from "./stopped"
import { atWork, showsWay } from "./story"
import type { TabData } from "./types"
import { useTurn } from "./use-actions"
import { RemoveLink, WayFacts } from "./way-facts"

/** The VPN server on one page: how it goes, who is on it, and how they get in. */
export function VPNServerTab({ data }: { data: TabData }) {
    const { t } = useTranslation("homeVpn")
    const power = useTurn()
    const apart = data.phone && showsWay(data.kind)
    const { stopped } = data.view
    return (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
            <div className="lg:col-span-2"><Hero data={data} power={power} /></div>
            {stopped && !atWork(data.run) && <div className="lg:col-span-2"><Stopped view={data.view} run={data.run} stopped={stopped} /></div>}
            <PeopleCard data={data} />
            {apart && (
                <Section title={t("fact.title")}>
                    <WayFacts data={data} />
                    <RemoveLink data={data} />
                </Section>
            )}
            <Aside data={data} />
        </div>
    )
}
