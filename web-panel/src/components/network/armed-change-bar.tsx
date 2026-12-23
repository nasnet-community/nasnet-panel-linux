import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { TriangleAlert } from "lucide-react"
import { Drain } from "@/components/motion"
import { Button } from "@/components/ui/button"
import { useRollbackNetworkApply } from "@/lib/queries/use-network"
import { useSecondsLeft, type SecondsLeft } from "@/hooks/use-seconds-left"
import { CONFIRM_SECONDS, askEnding, confirmWithFallback } from "@/lib/api/network"
import { toast } from "@/lib/toast"

interface Props extends Pick<SecondsLeft, "seconds" | "deadlineUnix" | "answeredAt"> {
    planId: number
    /** The router is still making the change, so its time to keep it hasn't started. */
    working?: boolean
    /** Where the panel may answer after the change, "" when it did not move. */
    altOrigin: string
    onSettled: () => void
}

/** The undo timer after a reload or on another page, when its dialog is gone. */
export function ArmedChangeBar({ planId, seconds, deadlineUnix, answeredAt, working = false, altOrigin, onSettled }: Props) {
    const { t } = useTranslation("router")
    const rollback = useRollbackNetworkApply()
    const left = useSecondsLeft({ seconds, deadlineUnix, answeredAt, window: CONFIRM_SECONDS }) ?? 0
    const [keeping, setKeeping] = useState(false)
    // Whatever was left when the page loaded is the only denominator we have.
    const [total] = useState(() => Math.max(1, left))

    // the router decides how it ends, so ask until it says
    const asking = working || left === 0
    useEffect(() => {
        if (!asking) return
        const id = setInterval(onSettled, 2000)
        return () => clearInterval(id)
    }, [asking, onSettled])

    const over = left === 0 && !working

    async function keep() {
        setKeeping(true)
        let ending = await confirmWithFallback(planId, Math.max(left, 1), altOrigin)
        // a yes whose answer got lost is still a yes
        if (ending === "unknown") ending = await askEnding(planId) ?? ending
        setKeeping(false)
        if (ending === "kept") toast.success(t("armed.kept"))
        else if (ending === "undone") toast.info(t("armed.alreadyBack"))
        else toast.error(t("armed.keepFailed"))
        onSettled()
    }

    const undo = () => rollback.mutate(planId, {
        onSuccess: () => {
            toast.success(t("change.wentBack"))
            onSettled()
        },
        onError: async (error) => {
            const ending = await askEnding(planId)
            if (ending === "undone") toast.success(t("change.wentBack"))
            else if (ending === "kept") toast.info(t("armed.alreadyKept"))
            else toast.error(t("armed.undoFailed"), { description: error.message })
            onSettled()
        },
    })

    return (
        <div role="alert" className="relative overflow-hidden rounded-xl border border-warning/50 bg-surface shadow-sm">
            <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between md:px-6">
                <div className="flex items-start gap-3">
                    <TriangleAlert aria-hidden className="mt-0.5 size-[18px] shrink-0 text-warning-text" />
                    <div>
                        <p className="font-semibold">{t("armed.title")}</p>
                        <p className="text-sm text-text-secondary tabular-nums">{working ? t("armed.working") : keeping ? t("change.keeping") : left > 0 ? t("armed.goesBack", { count: left }) : t("armed.over")}</p>
                    </div>
                </div>
                <div className="flex shrink-0 gap-2 [&>button]:max-md:h-11 [&>button]:max-md:flex-1">
                    <Button variant="outline" size="sm" loading={rollback.isPending} disabled={keeping || over} onClick={undo}>{t("change.undoNow")}</Button>
                    <Button size="sm" loading={keeping} disabled={rollback.isPending || over} onClick={() => void keep()}>{t("change.keep")}</Button>
                </div>
            </div>
            <Drain left={left} total={total} className="absolute inset-x-0 bottom-0 h-0.5 rounded-none" />
        </div>
    )
}
