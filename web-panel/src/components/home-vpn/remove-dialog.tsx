import { useState } from "react"
import { useNavigate } from "react-router"
import { useTranslation } from "react-i18next"
import { CircleAlert, DoorClosed, House, Server, Users, type LucideIcon } from "lucide-react"
import { Alert } from "@nasnet-community/ui"
import { useRemoveHomeVPN } from "@/lib/queries"
import { toast } from "@/lib/toast"
import type { HomeVPNView, HomeVPNWay } from "@/lib/types/home-vpn"
import { ChangeDialog } from "@/pages/setup/server/dialog"
import { CommandDialog } from "./command-dialog"
import { Effects } from "./effects"
import { sayFailed } from "./say"
import { peopleNames, portOf } from "./story"

/** What goes and what stays. When the VPS was silent, it ends with a command that cleans it later. */
export function RemoveDialog({ view, way, onClose }: { view: HomeVPNView; way: HomeVPNWay; onClose: () => void }) {
    const { t } = useTranslation("homeVpn")
    const navigate = useNavigate()
    const remove = useRemoveHomeVPN()
    const [command, setCommand] = useState("")
    const vps = way === "vps"
    const count = view.people.length
    const opened = view.modem?.opened_by ?? "none"

    const leave = () => { onClose(); void navigate("/dashboard") }
    const press = async () => {
        if (remove.isPending) return
        try {
            const gone = await remove.mutateAsync(vps ? "clean" : "")
            toast.success(t("toast.removed"))
            if (gone.command && gone.vps !== "cleaned") setCommand(gone.command)
            else leave()
        } catch (error) {
            sayFailed(error)
        }
    }

    if (command) return <CommandDialog title={t("remove.left")} text={t("remove.leftSub")} command={command} onClose={leave} />

    const effects: [LucideIcon, string, string][] = [
        vps ? [Server, t("remove.vps"), t("remove.vpsSub")] : [DoorClosed, t(`remove.port.${opened}`, { port: portOf(view) }), t(`remove.portSub.${opened}`)],
        [House, t("remove.home"), t("remove.homeSub")],
    ]
    if (count) effects.unshift([Users, t("remove.people", { names: peopleNames(view), count }), t("remove.peopleSub", { count })])
    return (
        <ChangeDialog
            title={t("remove.title")}
            desc={view.state === "on" ? t("remove.sub") : undefined}
            save={t("remove.button")}
            danger
            busy={remove.isPending}
            onSave={() => void press()}
            onClose={onClose}
            className="md:max-w-[520px]"
        >
            <Effects items={effects} />
            {vps && <Alert variant="warning"><CircleAlert aria-hidden /><p className="text-sm text-pretty">{t("remove.silent")}</p></Alert>}
        </ChangeDialog>
    )
}
