import { useId } from "react"
import { useTranslation } from "react-i18next"
import { RouterDrawing } from "@/components/machine"
import { Fit, Swap } from "@/components/motion"
import { Switch } from "@/components/ui/switch"
import { tabDrawing } from "./drawing"
import { HeroBody } from "./hero-body"
import { headline, showsWay } from "./story"
import type { TabData } from "./types"
import type { useTurn } from "./use-actions"
import { RemoveLink, WayFacts } from "./way-facts"

/** How it goes, what to do about it, and the router with the way in. */
export function Hero({ data, power }: { data: TabData; power: ReturnType<typeof useTurn> }) {
    const { t } = useTranslation("homeVpn")
    const id = useId()
    const { kind, view, phone } = data
    const { title, lead } = headline(data)
    const canSwitch = view.state === "on" || view.state === "switched_off"
    const noLine = kind === "switched_off" && view.why_not === "no_domestic_line"
    const drawing = tabDrawing(data)
    // On phones the way in has a card of its own, further down.
    const apart = phone && showsWay(kind)
    return (
        <Fit as="section" on={kind} aria-labelledby={id} data-kind={kind} className="grid overflow-hidden rounded-xl border border-border bg-surface shadow-sm lg:grid-cols-[minmax(0,440px)_minmax(0,1fr)]">
            <div className="flex min-w-0 flex-col gap-5 px-4 py-5 md:p-8">
                <div>
                    <div className="flex items-start justify-between gap-3">
                        <div role="status" className="min-w-0"><Swap as="div" fit on={title}>
                            <h2 id={id} className="text-[26px] leading-[34px] font-semibold tracking-tight text-balance rtl:tracking-normal">{title}</h2>
                        </Swap></div>
                        {canSwitch && <Switch className="mt-[5px]" aria-label={t("title")} checked={power.at(view)} disabled={power.busy || noLine} onCheckedChange={power.turn} />}
                    </div>
                    <p className="mt-1.5 text-base text-pretty text-text-secondary">{lead}</p>
                </div>
                <HeroBody data={data} power={power} noLine={noLine} />
                {showsWay(kind) && !apart && <WayFacts data={data} />}
                {!apart && kind !== "address_changed" && <RemoveLink data={data} />}
            </div>
            {drawing && (
                <div className="flex min-w-0 items-center justify-center border-border bg-surface-alt px-4 py-6 max-lg:border-t lg:border-s lg:py-7">
                    <RouterDrawing {...drawing} title={t("drawing")} className="w-full" />
                </div>
            )}
        </Fit>
    )
}
