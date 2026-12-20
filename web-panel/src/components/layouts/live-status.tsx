import { useTranslation } from "react-i18next"
import { StatusDot } from "@nasnet-community/ui"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { useEventsConnection, type ConnectionStatus } from "@/components/providers/events-provider"
import { intlLocale } from "@/i18n/format"

const DOT: Record<ConnectionStatus, string> = {
    connected: "online",
    connecting: "degraded",
    disconnected: "unknown",
    error: "offline",
}

/** The header's live-updates indicator: a dot with its state in words, and a
 *  popover saying what that state means for the page. */
export function LiveStatus() {
    const { t } = useTranslation("layout")
    const { status, since } = useEventsConnection()
    const label = t(`live.state.${status}`)
    const time = new Intl.DateTimeFormat(intlLocale(), { hour: "2-digit", minute: "2-digit" }).format(since)

    return (
        <Popover>
            <PopoverTrigger asChild>
                <button
                    type="button"
                    aria-label={t("live.aria", { state: label })}
                    className="text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-ring/50 flex h-9 items-center gap-2 rounded-md px-2.5 text-sm transition-colors outline-none focus-visible:ring-2 max-md:hidden"
                >
                    <StatusDot status={DOT[status]} pulse={status === "connected"} />
                    {label}
                </button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-72 space-y-2">
                <div className="flex items-center gap-2">
                    <StatusDot status={DOT[status]} />
                    <p className="text-sm font-medium">{t("live.title")}</p>
                    <span className="text-muted-foreground ms-auto text-xs">{label}</span>
                </div>
                <p className="text-muted-foreground text-sm">{t(`live.detail.${status}`)}</p>
                <p className="text-muted-foreground text-xs">{t("live.since", { time })}</p>
            </PopoverContent>
        </Popover>
    )
}
