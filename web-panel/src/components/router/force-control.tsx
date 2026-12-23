import { useTranslation } from "react-i18next"
import { useConfirm } from "@/components/ui/confirm-dialog"
import { Segment } from "@/components/router/parts"
import { toast } from "@/lib/toast"
import { isDomesticSlot } from "@/lib/network-labels"
import { useSetUplinkForce } from "@/lib/queries/use-router-health"
import type { UplinkSlot } from "@/lib/types/network"

type Force = "" | "up" | "down"

interface Props {
    name: string
    ifName: string
    force: string
    slot: UplinkSlot
    /** Another domestic line can take over. */
    hasSibling: boolean
}

/** Overrules the checks: a line stays in use, or stays out, until it is set back. */
export function ForceControl({ name, ifName, force, slot, hasSibling }: Props) {
    const { t } = useTranslation("router")
    const set = useSetUplinkForce()
    const confirm = useConfirm()

    const apply = (state: Force) => set.mutate({ ifName, state }, {
        onSuccess: () => toast.success(t(state === "" ? "force.backAuto" : state === "up" ? "force.isUp" : "force.isDown", { name })),
        onError: (e) => toast.error(t("force.failed"), { description: e.message }),
    })

    // Down is the one that takes the line away, so it asks first.
    const choose = async (picked: "auto" | "up" | "down") => {
        const state = picked === "auto" ? "" : picked
        if (state === "down") {
            const ok = await confirm({
                title: t("force.title", { name }),
                description: t(!isDomesticSlot(slot) ? "force.foreign" : hasSibling ? "force.sibling" : "force.only", { name }),
                confirmLabel: t("force.go"),
                variant: "warning",
            })
            if (!ok) return
        }
        apply(state)
    }

    return (
        <Segment
            label={t("force.label", { name })}
            value={force === "up" || force === "down" ? force : "auto"}
            disabled={set.isPending}
            options={[
                { value: "auto", label: t("force.auto") },
                { value: "up", label: t("force.up") },
                { value: "down", label: t("force.down") },
            ]}
            onChange={(v) => void choose(v)}
        />
    )
}
