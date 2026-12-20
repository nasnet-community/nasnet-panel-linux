import { useTranslation } from "react-i18next"
import { DangerZone } from "@/components/node/danger-zone"
import { useNodes } from "@/lib/queries"
import { isLocalNode } from "@/lib/node-kind"

/** This router's Wipe and Nuke. Both take the panel with them, so they live here, not on a node page. */
export function RouterDangerZone() {
    const { t } = useTranslation("settings")
    const nodes = useNodes()
    const local = nodes.data?.find(isLocalNode)
    if (!local) return <p className="text-sm text-muted-foreground">{nodes.isError ? t("routerDanger.loadFailed") : t("routerDanger.loading")}</p>
    return (
        <DangerZone
            nodeId={local.id} nodeName={local.name} canRemoveRecord={false} online={local.is_online}
            title={t("routerDanger.title")}
            note={t("routerDanger.note")}
        />
    )
}
