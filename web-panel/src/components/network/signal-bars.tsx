import { useTranslation } from "react-i18next"
import { signalBars } from "@/lib/api/network"
import { cn } from "@/lib/utils"

/** How well a Wi-Fi is heard, in four bars. */
export function SignalBars({ dbm }: { dbm: number }) {
    const { t } = useTranslation("router")
    const bars = signalBars(dbm)
    return (
        <span role="img" aria-label={t("wifi.signal", { bars })} className="flex shrink-0 items-end gap-0.5">
            {[1, 2, 3, 4].map((n) => <span key={n} className={cn("w-[3px] rounded-sm", n <= bars ? "bg-foreground" : "bg-border-strong")} style={{ height: n * 3 + 2 }} />)}
        </span>
    )
}
