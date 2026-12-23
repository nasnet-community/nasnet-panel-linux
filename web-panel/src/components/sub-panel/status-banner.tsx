import { motion } from "framer-motion"
import { useTranslation } from "react-i18next"
import { cn } from "@/lib/utils"

const statusConfig: Record<string, { textClass: string; bgClass: string }> = {
    active: { textClass: "text-emerald-700 dark:text-emerald-400", bgClass: "bg-emerald-500/10 border-emerald-500/20" },
    ending: { textClass: "text-amber-700 dark:text-amber-400", bgClass: "bg-amber-500/10 border-amber-500/20" },
    paused: { textClass: "text-amber-700 dark:text-amber-400", bgClass: "bg-amber-500/10 border-amber-500/20" },
    expired: { textClass: "text-red-600 dark:text-red-400", bgClass: "bg-red-500/10 border-red-500/20" },
    cancelled: { textClass: "text-red-600 dark:text-red-400", bgClass: "bg-red-500/10 border-red-500/20" },
    traffic_exhausted: { textClass: "text-red-600 dark:text-red-400", bgClass: "bg-red-500/10 border-red-500/20" },
    unknown: { textClass: "text-muted-foreground", bgClass: "bg-zinc-500/10 border-zinc-500/20" },
    pending: { textClass: "text-muted-foreground", bgClass: "bg-zinc-500/10 border-zinc-500/20" },
}

interface StatusBadgesProps {
    status: string
    /** Set on an active plan in its last week ("2 days", "23h"): the pill counts down instead. */
    endsIn?: string
}

export function StatusBadges({ status, endsIn }: StatusBadgesProps) {
    const { t } = useTranslation("customer")
    const key = endsIn !== undefined ? "ending" : statusConfig[status] ? status : "unknown"
    const config = statusConfig[key]
    const label = endsIn !== undefined ? t("status.endsIn", { time: endsIn }) : t(`status.${key}`)

    return (
        <motion.span
            initial={{ scale: 0.7, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ type: "spring", stiffness: 400, damping: 15, delay: 0.3 }}
            className={cn(
                "inline-flex items-center rounded-full border px-2.5 md:px-3 py-0.5 md:py-1 text-xs font-semibold shrink-0 whitespace-nowrap",
                config.bgClass, config.textClass
            )}
        >
            {label}
        </motion.span>
    )
}
