import { ShieldAlert } from "lucide-react"
import { useTranslation } from "react-i18next"
import { useConfirm } from "@/components/ui/confirm-dialog"
import { ruleText } from "@/components/router/change-flow"
import type { Verdict } from "@/lib/types/network"

/** Asks before a port opens a way in to this router itself. */
export function useAskExposure() {
    const { t } = useTranslation("router")
    const confirm = useConfirm()
    return (verdicts: Verdict[]) => confirm({
        title: t("forwards.exposeTitle"),
        description: verdicts.map(ruleText).join(" ") || t("forwards.exposeFallback"),
        confirmLabel: t("forwards.exposeGo"),
        variant: "warning",
        typeToConfirm: "CONFIRM",
        icon: <ShieldAlert className="h-5 w-5" />,
    })
}
