import { cn } from "@/lib/utils"
import { Aside } from "./aside"
import { Hero } from "./hero"
import { PeopleCard } from "./people-card"
import { Stopped } from "./stopped"
import { atWork, helpFor } from "./story"
import type { TabData } from "./types"
import { useTurn } from "./use-actions"

/** The VPN server on one page: how it goes, who is on it, and how they get in. */
export function VPNServerTab({ data }: { data: TabData }) {
    const power = useTurn()
    const { stopped } = data.view
    const help = helpFor(data)
    return (
        <div className="grid gap-6">
            <Hero data={data} power={power} />
            {stopped && !atWork(data.run) && <Stopped view={data.view} run={data.run} stopped={stopped} />}
            {/* Side by side only where the list of people keeps room for their names. */}
            <div className={cn("grid gap-6", help && "xl:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]")}>
                <PeopleCard data={data} />
                {help && <Aside help={help} view={data.view} />}
            </div>
        </div>
    )
}
