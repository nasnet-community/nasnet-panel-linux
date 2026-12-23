import { Badge } from "@/components/ui/badge"
import { useTranslation } from "react-i18next"

// Subscription status badge
const subscriptionVariants: Record<string, "success" | "warning" | "danger" | "outline"> = {
    active: "success",
    paused: "warning",
    expired: "danger",
    cancelled: "outline",
    traffic_exhausted: "danger",
}

const subscriptionLabels: Record<string, string> = {
    active: "status.subscription.active",
    paused: "status.subscription.paused",
    expired: "status.subscription.expired",
    cancelled: "status.subscription.cancelled",
    traffic_exhausted: "status.subscription.exhausted",
}

export function SubscriptionStatusBadge({ status, className }: { status: string; className?: string }) {
    const { t } = useTranslation("common")
    return (
        <Badge variant={subscriptionVariants[status] || "outline"} className={className}>
            {subscriptionLabels[status] ? t(subscriptionLabels[status]) : status}
        </Badge>
    )
}

// Payment status badge
const paymentVariants: Record<string, "success" | "warning" | "danger" | "outline"> = {
    completed: "success",
    pending: "warning",
    failed: "danger",
    refunded: "outline",
}

const paymentLabels: Record<string, string> = {
    completed: "status.payment.completed",
    pending: "status.payment.pending",
    failed: "status.payment.failed",
    refunded: "status.payment.refunded",
}

export function PaymentStatusBadge({ status, className }: { status: string; className?: string }) {
    const { t } = useTranslation("common")
    return (
        <Badge variant={paymentVariants[status] || "outline"} className={className}>
            {paymentLabels[status] ? t(paymentLabels[status]) : status.charAt(0).toUpperCase() + status.slice(1)}
        </Badge>
    )
}

// User status badge
export function UserStatusBadge({ isBanned, isAdmin, className }: { isBanned: boolean; isAdmin: boolean; className?: string }) {
    const { t } = useTranslation("common")
    if (isBanned) return <Badge variant="danger" className={className}>{t("status.user.banned")}</Badge>
    if (isAdmin) return <Badge variant="default" className={className}>{t("status.user.admin")}</Badge>
    return <Badge variant="success" className={`font-semibold bg-emerald-500/20 border-emerald-500/30 ${className || ""}`}>{t("status.user.active")}</Badge>
}
