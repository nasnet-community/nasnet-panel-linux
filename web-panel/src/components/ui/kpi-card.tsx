import { useEffect, useRef, useState } from "react"
import { StatCard } from "@nasnet-community/ui"

function AnimatedNumber({ value, prefix = "", suffix = "" }: { value: number; prefix?: string; suffix?: string }) {
    const [displayValue, setDisplayValue] = useState(value)
    const prevValueRef = useRef(value)

    useEffect(() => {
        const from = prevValueRef.current
        prevValueRef.current = value
        if (from === value) return

        const duration = 800
        const steps = 24
        const diff = value - from
        const stepValue = diff / steps
        let current = from

        const timer = setInterval(() => {
            current += stepValue
            if ((diff > 0 && current >= value) || (diff < 0 && current <= value)) {
                setDisplayValue(value)
                clearInterval(timer)
            } else {
                setDisplayValue(Math.floor(current))
            }
        }, duration / steps)

        return () => clearInterval(timer)
    }, [value])

    return <>{prefix}{displayValue.toLocaleString()}{suffix}</>
}

interface KpiCardProps {
    title: string
    value: string | number
    description?: string
    icon: React.ComponentType<{ className?: string }>
    trend?: "up" | "down"
    trendValue?: string
    variant?: "default" | "success" | "warning" | "danger"
    /** Kept for callers; nasnet-ui's StatCard has one size. */
    compact?: boolean
}

const TONE = { default: "neutral", success: "success", warning: "warning", danger: "destructive" } as const

/** The panel's stat card: nasnet-ui's StatCard with a counting-up number. */
export function KpiCard({ title, value, description, icon, trend, trendValue, variant = "default" }: KpiCardProps) {
    return (
        <StatCard
            label={title}
            value={typeof value === "number" ? <AnimatedNumber value={value} /> : value}
            hint={description}
            icon={icon}
            tone={TONE[variant]}
            trend={trend && trendValue ? { direction: trend, value: trendValue } : undefined}
        />
    )
}
