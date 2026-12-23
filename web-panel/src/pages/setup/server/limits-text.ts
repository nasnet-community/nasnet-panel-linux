import { useTranslation } from "react-i18next"
import { intlLocale } from "@/i18n/format"

export function endDate(days: number): string {
    const date = new Date()
    date.setDate(date.getDate() + days)
    return date.toLocaleDateString(intlLocale(), { day: "numeric", month: "long", year: "numeric" })
}

/** "50 GB, until January 21, 2027", or that there is no limit. */
export function useLimitsText() {
    const { t } = useTranslation("setupServer")
    return (gb: number, days: number) => {
        if (gb && days) return t("limits.both", { gb, date: endDate(days) })
        if (gb) return t("limits.data", { gb })
        if (days) return t("limits.until", { date: endDate(days) })
        return t("limits.none")
    }
}
