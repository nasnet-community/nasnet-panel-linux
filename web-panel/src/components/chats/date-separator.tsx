import { format, isToday, isYesterday } from "date-fns"
import { useTranslation } from "react-i18next"
import { dateLocale } from "@/i18n/format"

export function DateSeparator({ iso }: { iso: string }) {
    const { t } = useTranslation("chats")
    const d = new Date(iso)
    const label = isToday(d) ? t("date.today") : isYesterday(d) ? t("date.yesterday") : format(d, "EEE, MMM d", { locale: dateLocale() })
    return (
        <div className="my-2 flex justify-center">
            <span className="rounded-full bg-muted px-3 py-0.5 text-[11px] uppercase tracking-wide text-muted-foreground">
                {label}
            </span>
        </div>
    )
}
